// Run: npx tsx --test tests/payer-reconcile-withheld.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  externalLedgerDayInWindow,
  robinhoodPossibleWithheldInWindow,
  loadExternalLedgerTxHashes,
  externalLedgerFor,
} from "@/lib/settlements/payer-external-ledgers";
import { reconcilePayerTransfers } from "@/lib/settlements/payer-reconcile";
import { ROBINHOOD_CAIP2 } from "@/lib/observatory/evm-lane-ingest";
import { VET402_ROBINHOOD_L1_PAYER } from "@/lib/kpi/own-payers";

const NETWORK = ROBINHOOD_CAIP2;
const PAYER = VET402_ROBINHOOD_L1_PAYER;
const own = { byNetwork: new Map<string, Set<string>>() };

function tx(i: number) {
  return `0x${String(i).padStart(64, "0")}`;
}

function transfer(txHash: string) {
  return { txHash, from: PAYER, to: "0xpay", value: "1000", blockTime: "2026-12-31T00:00:00.000Z" };
}

test("reconcile: surplus 2 and withheld cap 2 → unrecorded 0 and possibleWithheld 2", () => {
  const r = reconcilePayerTransfers({
    network: NETWORK,
    payer: PAYER,
    transfers: [transfer(tx(1)), transfer(tx(2))],
    purchaseTxHashes: new Set(),
    possibleWithheldRowCap: 2,
    ownWallets: own,
  });
  assert.equal(r.unrecorded, 0);
  assert.equal(r.possibleWithheld, 2);
  assert.deepEqual(r.unrecordedTxs, []);
});

test("reconcile: surplus 3 and withheld cap 2 → unrecorded 1", () => {
  const r = reconcilePayerTransfers({
    network: NETWORK,
    payer: PAYER,
    transfers: [transfer(tx(1)), transfer(tx(2)), transfer(tx(3))],
    purchaseTxHashes: new Set(),
    possibleWithheldRowCap: 2,
    ownWallets: own,
  });
  assert.equal(r.unrecorded, 1);
  assert.equal(r.possibleWithheld, 2);
  // Nothing tells which one is unrecorded, so the alert names all three.
  assert.deepEqual(r.unrecordedTxs, [tx(1), tx(2), tx(3)]);
});

test("reconcile: withheld cap 0 leaves unrecorded unchanged", () => {
  const r = reconcilePayerTransfers({
    network: NETWORK,
    payer: PAYER,
    transfers: [transfer(tx(1))],
    purchaseTxHashes: new Set(),
    ownWallets: own,
  });
  assert.equal(r.unrecorded, 1);
  assert.equal(r.possibleWithheld, undefined);
});

test("robinhood roots: withheld outside the window are not counted", () => {
  const body = JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/evm-lane/robinhood-roots.json"), "utf8"));
  const narrow = robinhoodPossibleWithheldInWindow(body, {
    from: new Date("2026-09-29T00:00:00.000Z"),
    to: new Date("2026-09-29T23:59:59.999Z"),
  });
  assert.equal(narrow.ok, true);
  if (!narrow.ok) return;
  const wide = robinhoodPossibleWithheldInWindow(body, {
    from: new Date("2026-09-30T00:00:00.000Z"),
    to: new Date("2026-10-02T00:00:00.000Z"),
  });
  assert.equal(wide.ok, true);
  if (!wide.ok) return;
  assert.equal(narrow.count, 0);
  assert.ok(wide.count > 0);
});

test("robinhood roots: invalid day string does not add withheld for that day", () => {
  const body = {
    kind: "vet402-evm-roots",
    version: 0,
    lane: "robinhood",
    chain: ROBINHOOD_CAIP2,
    days: [{ day: "not-a-date", leaves: [{ leafIndex: 0, withheld: true }] }],
  };
  const out = robinhoodPossibleWithheldInWindow(body, {
    from: new Date("2026-01-01T00:00:00.000Z"),
    to: new Date("2026-01-02T00:00:00.000Z"),
  });
  assert.equal(out.ok, true);
  if (!out.ok) return;
  assert.equal(out.count, 0);
});

test("externalLedgerDayInWindow rejects bad day strings", () => {
  assert.equal(externalLedgerDayInWindow("2026-01-01", { from: new Date("2026-01-01Z"), to: new Date("2026-01-01Z") }), true);
  assert.equal(externalLedgerDayInWindow("bad", { from: new Date("2026-01-01Z"), to: new Date("2026-01-02Z") }), null);
});

test("load robinhood ledger unavailable still fails closed", async () => {
  const ledger = externalLedgerFor(NETWORK, PAYER)!;
  const out = await loadExternalLedgerTxHashes(
    ledger,
    { from: new Date("2026-09-30T00:00:00Z"), to: new Date("2026-10-02T00:00:00Z") },
    {
      deadlineAt: Date.now() + 5000,
      fetchImpl: async () => ({ status: 500, json: async () => ({}) }),
    },
  );
  assert.equal(out.ok, false);
});

test("inclusive UTC day: midnight `to` counts that day and not the next", () => {
  const body = {
    kind: "vet402-evm-roots",
    version: 0,
    lane: "robinhood",
    chain: ROBINHOOD_CAIP2,
    days: [
      { day: "2026-01-01", leaves: [{ leafIndex: 0, withheld: true }] },
      { day: "2026-01-02", leaves: [{ leafIndex: 0, withheld: true }, { leafIndex: 1, withheld: false }] },
      { day: "2026-01-03", leaves: [{ leafIndex: 0, withheld: true }] },
      { day: "2026-01-04", leaves: [{ leafIndex: 0, withheld: true }] },
    ],
  };
  const out = robinhoodPossibleWithheldInWindow(body, {
    from: new Date("2026-01-02T00:00:00.000Z"),
    to: new Date("2026-01-03T00:00:00.000Z"),
  });
  assert.equal(out.ok, true);
  if (!out.ok) return;
  assert.equal(out.count, 2);
});

test("cap does not reclassify a purchase-matched transfer", () => {
  const r = reconcilePayerTransfers({
    network: NETWORK,
    payer: PAYER,
    transfers: [transfer(tx(1)), transfer(tx(2))],
    purchaseTxHashes: new Set([tx(1)]),
    possibleWithheldRowCap: 5,
    ownWallets: own,
  });
  assert.equal(r.matched, 1);
  assert.equal(r.possibleWithheld, 1);
  assert.equal(r.unrecorded, 0);
  assert.deepEqual(r.unrecordedTxs, []);
});

test("the same withheld leaf listed twice counts once", () => {
  const count = (days: unknown) => {
    const out = robinhoodPossibleWithheldInWindow(
      { kind: "vet402-evm-roots", version: 0, lane: "robinhood", chain: ROBINHOOD_CAIP2, days },
      { from: new Date("2026-01-02T00:00:00.000Z"), to: new Date("2026-01-03T00:00:00.000Z") },
    );
    return out.ok ? out.count : null;
  };
  const leaf = { leafIndex: 0, withheld: true };
  assert.equal(count([{ day: "2026-01-02", leaves: [leaf, leaf] }]), 1);
  assert.equal(count([{ day: "2026-01-02", leaves: [leaf] }, { day: "2026-01-02", leaves: [leaf] }]), 1);
  assert.equal(count([{ day: "2026-01-02", leaves: [leaf] }, { day: "2026-01-03", leaves: [leaf] }]), 2);
  assert.equal(count([{ day: "2026-01-02", leaves: [{ withheld: true }, { withheld: true }] }]), 2);
});
