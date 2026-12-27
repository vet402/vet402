import assert from "node:assert/strict";
import { test } from "node:test";
import {
  offeredPayToFromProbeMeta,
  paytoChangeSignalsOf,
  type PaytoChangeSignals,
} from "@/lib/decision/payto-change";
import type { ProbeInput } from "@/lib/decision/seller-facts";

const NET = "eip155:8453";
const A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

const meta = (payTo: string) => ({
  offered: [{ amount: "1000", asset: "0xusdc", network: NET, payTo }],
});

function probe(at: string, payTo: string): ProbeInput & { rawMeta: unknown } {
  return {
    probedAt: at,
    verdict: "pass",
    dialect: "v2",
    failReason: null,
    priceAmount: "declared",
    priceAsset: null,
    payTo: "declared",
    rawMeta: meta(payTo),
  };
}

test("offeredPayToFromProbeMeta reads payTo on matching network", () => {
  assert.equal(offeredPayToFromProbeMeta(meta(A), NET), A);
});

test("offeredPayToFromProbeMeta returns null when the catalog network is absent from offered", () => {
  const wrongNet = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
  assert.equal(offeredPayToFromProbeMeta(meta(A), wrongNet), null);
});

test("payto_changed_unverified when payTo shifts and no delivery proof", () => {
  const probes = [probe("2026-11-30T12:00:00.000Z", B), probe("2026-11-29T12:00:00.000Z", A)];
  const s: PaytoChangeSignals = paytoChangeSignalsOf(probes, [], new Set(), NET);
  assert.equal(s.unverified, true);
  assert.equal(s.declared, false);
  assert.equal(s.currentPayTo, B);
});

test("no unverified when verified_pay_to_by_network covers the new payTo", () => {
  const probes = [probe("2026-11-30T12:00:00.000Z", B), probe("2026-11-29T12:00:00.000Z", A)];
  const s = paytoChangeSignalsOf(
    probes,
    [{ network: NET, pay_to: B, purchase_id: "eip155:8453:0xtx", verified_at: "2026-11-29T00:00:00.000Z" }],
    new Set(),
    NET,
  );
  assert.equal(s.unverified, false);
});

test("payto_changed_declared is added for a verified payee wallet, and the unverified WARN stays (a registration is not tied to the seller)", () => {
  const probes = [probe("2026-11-30T12:00:00.000Z", B), probe("2026-11-29T12:00:00.000Z", A)];
  const s = paytoChangeSignalsOf(probes, [], new Set([B]), NET);
  assert.equal(s.unverified, true);
  assert.equal(s.declared, true);
});

test("regression: without verified delivery match the unverified signal must fire", () => {
  const probes = [probe("2026-11-30T12:00:00.000Z", B), probe("2026-11-29T12:00:00.000Z", A)];
  const broken = paytoChangeSignalsOf(probes, [], new Set([A]), NET);
  assert.equal(broken.unverified, true, "verified payee registration on the old wallet must not clear unverified on the new wallet");
  const fixed = paytoChangeSignalsOf(
    probes,
    [{ network: NET, pay_to: "0xcccccccccccccccccccccccccccccccccccccccc", purchase_id: null, verified_at: "2026-11-28T00:00:00.000Z" }],
    new Set(),
    NET,
  );
  assert.equal(fixed.unverified, true, "sabotage: unrelated verified row must not suppress unverified");
});
test("the signal stays after the new payTo is seen twice, until a delivery to it is verified", () => {
  const probes = [
    probe("2026-11-30T18:00:00.000Z", B),
    probe("2026-11-30T12:00:00.000Z", B),
    probe("2026-11-29T12:00:00.000Z", A),
  ];
  const s = paytoChangeSignalsOf(probes, [], new Set(), NET);
  assert.equal(s.unverified, true);
  assert.equal(s.previousPayTo, A);
  const covered = paytoChangeSignalsOf(
    probes,
    [{ network: NET, pay_to: B, purchase_id: "p", verified_at: "2026-11-30T19:00:00.000Z" }] as never,
    new Set(),
    NET,
  );
  assert.equal(covered.unverified, false);
});

test("one payTo for the whole window is not a change", () => {
  const probes = [probe("2026-11-30T18:00:00.000Z", A), probe("2026-11-30T12:00:00.000Z", A)];
  assert.equal(paytoChangeSignalsOf(probes, [], new Set(), NET).unverified, false);
});
