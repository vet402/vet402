// Celo accept verdict (2027-01-05.1, r2) — pure functions.
// Run: npx tsx --test tests/celo-accept-0102.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  catalogFreshForL1Candidate,
  celoGateDeclaredPayTos,
  isCeloNamedNetwork,
  resourceRowsIncludeCeloNetworkColumn,
} from "@/lib/answer/celo-accept-verdict";
import type { ReasonExplanation } from "@/lib/decision/reason-explain";
import { withNetworkCap, NETWORK_NOT_DELIVERED } from "@/lib/answer-summary/network-cap";
import { CELO_ACCEPT_VERDICT_RULES_ROW } from "@/lib/decision/rules-version";
import { CATALOG_SOURCE } from "@/lib/observatory/catalog-source";
import { CELO_USDC } from "@/lib/observatory/x402-payer";
import { scopeOnDeclared, scopeToNetwork } from "@/lib/decision/network-terms";
import { checkSellerNextFields } from "@/lib/mcp/check-seller-next";
import { payToFlagsOf } from "@/lib/payto-flags/ofac-sdn";
import { applyPayToSanctionsToSellerAnswer } from "@/lib/decision/payto-sanctions-enforce";
import { SDN_SNAPSHOT } from "@/lib/payto-flags/ofac-sdn";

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

test("cond 2: scopeOnDeclared + withNetworkCap drops ALLOW when Celo undelivered", () => {
  const scope = scopeOnDeclared(
    scopeToNetwork(
      {
        verified_terms: {
          network: BASE,
          pay_to: PAY_A,
          asset: CELO_USDC,
          amount: "1",
          decimals: 6,
          purchase_id: "p",
          verified_at: "2027-01-06T00:00:00.000Z",
          scheme: "exact",
          protocol: "x402",
        },
        terms_by_network: [{ network: BASE, delivered_at: "2027-01-06T00:00:00.000Z", observatory_id: "x", terms: null }],
        scoredAt: "2027-01-06T00:00:00.000Z",
        catalog_pay_to: PAY_A,
      },
      CELO,
    ),
    [PAY_A],
  );
  const scoredAt = new Date(Math.max(Date.now(), Date.parse(CELO_ACCEPT_VERDICT_RULES_ROW.effectiveAtUtc)) + 86_400_000).toISOString();
  const capped = withNetworkCap({ recommendation: "ALLOW", reason_codes: [], reasons: [] }, scope, CELO, scoredAt);
  assert.deepEqual(capped.recommendation, "WARN");
  assert.deepEqual(capped.listing_recommendation, "ALLOW");
  assert.deepEqual(capped.reason_codes, [NETWORK_NOT_DELIVERED]);
  const next = checkSellerNextFields({
    recommendation: capped.recommendation,
    notInCatalog: false,
    url: "https://example.test/",
    protectSupported: false,
    legacyNext: "Pay on this network.",
  });
  assert.equal(next.next_action, "Pay on this network.");
});

test("cond 4: declared pay_tos use the same payToFlagsOf lookup as listed terms", () => {
  const listedOnly = payToFlagsOf([PAY_A]);
  const withDeclared = payToFlagsOf([PAY_A, PAY_B]);
  assert.deepEqual(
    withDeclared.filter((f) => f.pay_to.toLowerCase() === PAY_A.toLowerCase()),
    listedOnly,
  );
});

test("cond 4b: sanctions on second declared pay_to blocks before withNetworkCap", () => {
  const listed = SDN_SNAPSHOT.addresses.find((a) => /^0x/.test(a.address))!.address;
  const flags = payToFlagsOf([PAY_A, listed]);
  const blocked = applyPayToSanctionsToSellerAnswer({
    recommendation: "ALLOW",
    reason_codes: [],
    reasons: [],
    pay_to_flags: flags.filter((f) => f.list != null),
  });
  assert.equal(blocked.recommendation, "BLOCK");
  assert.ok((blocked.reason_codes as string[]).includes("pay_to_on_public_sanctions_list"));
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

test("scopeOnDeclared clears unread deliveredHere for cap", () => {
  const scope = scopeOnDeclared(
    { terms: null, other: { network: CELO, network_name: "Celo", delivered_at: "2027-01-01", record_url: null, note: "vet402 could not read its purchases on Celo for this answer." }, deliveredHere: null },
    [PAY_A],
  );
  assert.equal(scope.deliveredHere, false);
  assert.ok(scope.other);
});

test("an unread Celo delivery keeps the ordinary network_not_delivered text", () => {
  const unread = { terms: null, deliveredHere: null, other: { network: CELO, network_name: "Celo", delivered_at: "2027-01-01T00:00:00.000Z", record_url: null, note: "vet402 could not read its purchases on Celo for this answer." } };
  const scoredAt = new Date(Date.parse(CELO_ACCEPT_VERDICT_RULES_ROW.effectiveAtUtc) + 86_400_000).toISOString();
  const capped = withNetworkCap({ recommendation: "ALLOW", reason_codes: [], reasons: [] as ReasonExplanation[] }, scopeOnDeclared(unread, [PAY_A]), CELO, scoredAt);
  assert.deepEqual([capped.recommendation, capped.reason_codes], ["WARN", [NETWORK_NOT_DELIVERED]]);
  assert.equal(capped.reasons.at(-1)!.text.includes("went to a recipient"), false);
});

test("a Celo delivery paid in another token is not a delivery to a gated recipient", () => {
  const other = "0x" + "11".repeat(20);
  const declared = celoGateDeclaredPayTos([celoAccept(PAY_A), { ...celoAccept(PAY_B), asset: other }]);
  assert.deepEqual(declared, [PAY_A.toLowerCase()]);
  const at = "2027-01-06T00:00:00.000Z";
  const terms = { network: CELO, pay_to: PAY_B, asset: other, amount: "1", decimals: 6, purchase_id: "p", verified_at: at, scheme: "exact", protocol: "x402" } as const;
  const scope = scopeOnDeclared(scopeToNetwork({ verified_terms: terms, terms_by_network: [{ network: CELO, delivered_at: at, observatory_id: "x", terms }], scoredAt: at, catalog_pay_to: PAY_A }, CELO), declared);
  const capped = withNetworkCap({ recommendation: "ALLOW", reason_codes: [], reasons: [] as ReasonExplanation[] }, scope, CELO, at);
  assert.deepEqual([capped.recommendation, capped.reason_codes, scope.terms], ["WARN", [NETWORK_NOT_DELIVERED], null]);
  assert.equal(capped.reasons.at(-1)!.text, "vet402's last delivered purchase on the network you named went to a recipient that is not in the USDC payments its 402 offers there and vet402 can test.");
  assert.equal(scope.other!.note, "Its last delivered purchase on Celo was on 2027-01-06, to a recipient that is not in the USDC payments its 402 offers and vet402 can test on Celo.");
});
