// Celo accept verdict (2027-01-05.1) — pure functions.
// Run: npx tsx --test tests/celo-accept-0102.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  catalogFreshForL1Candidate,
  celoGateDeclaredPayTos,
  celoNetworkPurchases,
  celoVerifiedPayTosMismatch,
  countCeloDelivered,
  finishCeloAcceptSellerAnswer,
  isCeloNamedNetwork,
  payToFlagsIncludingDeclared,
  resourceRowsIncludeCeloNetworkColumn,
} from "@/lib/answer/celo-accept-verdict";
import { CELO_ACCEPT_VERDICT_RULES_ROW } from "@/lib/decision/rules-version";
import { CATALOG_SOURCE } from "@/lib/observatory/catalog-source";
import { CELO_USDC } from "@/lib/observatory/x402-payer";
import { scopeToNetwork } from "@/lib/decision/network-terms";
import { payToFlagsOf } from "@/lib/payto-flags/ofac-sdn";

const CELO = "eip155:42220";
const BASE = "eip155:8453";
const PAY_A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const PAY_B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

const celoAccept = (payTo: string) => ({
  scheme: "exact",
  network: CELO,
  amount: "1000",
  asset: CELO_USDC,
  payTo,
  extra: { name: "USDC", version: "2" },
});

test("rules row 2027-01-05.1 is scheduled", () => {
  assert.equal(CELO_ACCEPT_VERDICT_RULES_ROW.version, "2027-01-05.1");
});

test("gate: only signable Celo USDC accepts declare pay_tos (cond 9 keeps all)", () => {
  const raw = [celoAccept(PAY_A), celoAccept(PAY_B), { ...celoAccept(PAY_A), asset: "0x" + "11".repeat(20) }];
  const payTos = celoGateDeclaredPayTos(raw).sort();
  assert.deepEqual(payTos, [PAY_A.toLowerCase(), PAY_B.toLowerCase()].sort());
});

test("cond 1: celoNetworkPurchases ignores Base rows on same listing", () => {
  const purchases = [
    { attempted_at: "t", network: BASE, status: "settled", tx_hash: "0x1", explorer_url: null, delivered: true },
    { attempted_at: "t", network: CELO, status: "settled", tx_hash: "0x2", explorer_url: null, delivered: true },
  ];
  assert.equal(celoNetworkPurchases(purchases, CELO).length, 1);
  assert.equal(countCeloDelivered(purchases, CELO), 1);
});

test("cond 2: zero Celo delivered strips ALLOW (same network_not_delivered)", () => {
  const scope = scopeToNetwork(
    {
      verified_terms: { network: BASE, pay_to: PAY_A, asset: CELO_USDC, amount: "1", decimals: 6, purchase_id: "p", verified_at: "2027-01-06T00:00:00.000Z", scheme: "exact", protocol: "x402" },
      terms_by_network: [{ network: BASE, delivered_at: "2027-01-06T00:00:00.000Z", observatory_id: "x", terms: null }],
      scoredAt: "2027-01-06T00:00:00.000Z",
      catalog_pay_to: PAY_A,
    },
    CELO,
  );
  const out = finishCeloAcceptSellerAnswer(
    {
      recommendation: "ALLOW",
      reason_codes: [],
      reasons: [],
      delivery: { delivered: 5, paid_attempts: 5, delivered_on_asked_network: 0 },
      l1_purchases: [],
      verified_pay_to_by_network: [],
      pay_to_flags: [],
    },
    {
      askedNetwork: CELO,
      declaredPayTos: [PAY_A],
      purchases: [{ attempted_at: "t", network: BASE, status: "settled", tx_hash: "0x1", explorer_url: null, delivered: true }],
      scope,
      scoredAt: "2027-01-06T00:00:00.000Z",
      flaggedBeforeCap: false,
    },
  );
  assert.notEqual(out.recommendation, "ALLOW");
  assert.ok((out.reason_codes as string[]).includes("network_not_delivered"));
});

test("cond 4: declared pay_tos run through the same pay_to_flags lookup as check", () => {
  const flags = payToFlagsIncludingDeclared([], [PAY_A, PAY_B]);
  assert.deepEqual(flags, payToFlagsOf([PAY_A, PAY_B]));
});

test("cond 5: verified Celo pay_to outside declared set blocks ALLOW", () => {
  const out = finishCeloAcceptSellerAnswer(
    {
      recommendation: "ALLOW",
      reason_codes: [],
      reasons: [],
      delivery: { delivered: 1, paid_attempts: 1 },
      verified_pay_to_by_network: [{ network: CELO, pay_to: PAY_B }],
      pay_to_flags: [],
    },
    {
      askedNetwork: CELO,
      declaredPayTos: [PAY_A],
      purchases: [{ attempted_at: "t", network: CELO, status: "settled", tx_hash: "0x1", explorer_url: null, delivered: true }],
      scope: { terms: null, other: null, deliveredHere: true },
      scoredAt: "2027-01-06T00:00:00.000Z",
      flaggedBeforeCap: false,
    },
  );
  assert.equal(celoVerifiedPayTosMismatch([PAY_A], [{ pay_to: PAY_B }]), true);
  assert.notEqual(out.recommendation, "ALLOW");
});

test("cond 7/11: resource with Celo column row is detected", () => {
  assert.equal(resourceRowsIncludeCeloNetworkColumn([{ network: CELO }]), true);
  assert.equal(resourceRowsIncludeCeloNetworkColumn([{ network: BASE }]), false);
  assert.equal(isCeloNamedNetwork("celo"), true);
  assert.equal(isCeloNamedNetwork(BASE), false);
});

test("cond 10: stale cdp_bazaar last_seen fails L1 fresh gate", () => {
  const now = Date.parse("2027-06-01T00:00:00.000Z");
  assert.equal(catalogFreshForL1Candidate(CATALOG_SOURCE, "2027-01-01T00:00:00.000Z", now), false);
  assert.equal(catalogFreshForL1Candidate("circle", "2020-01-01T00:00:00.000Z", now), true);
});