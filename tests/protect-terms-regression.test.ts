// python3 /Users/takeshi/Takeshi_Automation/output/1223/factory/memcap.py -- env -u DATABASE_URL npx tsx --test --test-force-exit --test-concurrency=2 tests/protect-terms-regression.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import { attachProtectTermsToCheck } from "@/lib/protect-terms/attach";
import { protectTermsT1, protectTermsJ1 } from "@/lib/protect-terms/copy";
import { findListingVerdict } from "@/lib/protect-terms/find-filter";
import { matchProtectTerms, type ProtectTermsItem, type ProtectTermsOffer } from "@/lib/protect-terms/match";

const NOW = Date.UTC(2027, 0, 20, 10, 5);
const SEC = NOW / 1000;
const HOUR = 3_600_000;
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const ORIGIN = "https://shop.example.com";
const HASH = `0x${"ab".repeat(32)}`;

const offer = (over: Partial<ProtectTermsOffer> = {}): ProtectTermsOffer => ({
  network: "eip155:8453",
  token: USDC,
  orderMin: "500000",
  orderMax: "2000000",
  payerCanReclaimAfterSecondsMax: 3600,
  ...over,
});
const item = (over: Partial<ProtectTermsItem> = {}): ProtectTermsItem => ({
  origin: ORIGIN,
  method: "GET",
  path: "/price",
  declarationHash: HASH,
  requiredKeys: ["price", "symbol"],
  termsSince: SEC - 7200,
  offers: [offer()],
  ...over,
});
const mark = (over: Record<string, unknown> = {}, amount = "500000") => ({
  offers: [{ network: "eip155:8453", asset: USDC, amount }],
  origin: ORIGIN,
  declaration_hash: HASH,
  ...over,
});

function baseQuery(over: Record<string, unknown> = {}) {
  return {
    terms: { asOf: SEC - 60, validUntil: SEC + 1140, items: [item()] },
    trust: "ALLOW" as const,
    listing: { url: `${ORIGIN}/price`, method: "GET" },
    probe: { probedAtMs: NOW - HOUR, mark: mark() },
    nowMs: NOW,
    answer: { recommendation: "ALLOW" as const, notInCatalog: false, payToFlags: 0, fullUrlNeeded: false },
    ...over,
  };
}

test("regression: wrong hash hides terms (protect-terms-match.test.ts)", () => {
  assert.equal(
    matchProtectTerms({
      ...baseQuery(),
      probe: { probedAtMs: NOW - HOUR, mark: mark({ declaration_hash: `0x${"cd".repeat(32)}` }) },
    }),
    null,
  );
});

test("regression: pay_to_flags on ALLOW prevents preview (protect-terms-find.test.ts)", () => {
  assert.equal(findListingVerdict({ recommendation: "ALLOW", pay_to_flags: ["payee_mismatch"] }).payToFlags, 1);
  assert.equal(
    matchProtectTerms({
      ...baseQuery(),
      answer: { recommendation: "ALLOW", notInCatalog: false, payToFlags: 1, fullUrlNeeded: false },
    }),
    null,
  );
});

test("regression: other_payments_covered must stay false (protect-terms-copy.test.ts)", () => {
  const j1 = protectTermsJ1({
    network: "eip155:8453",
    orderMinUsdc: "0.50",
    orderMaxUsdc: "2.00",
    requiredKeys: ["a"],
    payerCanReclaimAfterSecondsMax: 3600,
    asOfMs: NOW,
  });
  assert.equal(j1.other_payments_covered, false);
});

test("regression: T1 must not enumerate key names (protect-terms-copy.test.ts)", () => {
  const t1 = protectTermsT1({
    network: "eip155:8453",
    orderMinUsdc: "0.50",
    orderMaxUsdc: "2.00",
    requiredKeys: ["secret_key_name"],
    payerCanReclaimAfterSecondsMax: 3600,
    asOfMs: NOW,
  });
  assert.doesNotMatch(t1, /secret_key_name/);
});

test("regression: attach skips field when JSON exceeds cap (protect-terms-copy.test.ts)", async () => {
  process.env.PROTECT_TERMS_ENABLED = "true";
  process.env.PROTECT_TERMS_FETCH_ENABLED = "true";
  const stub = {
    recommendation: "ALLOW",
    reason_codes: [] as string[],
    next_action: "hold",
    x: "y".repeat(9900),
  };
  const out = await attachProtectTermsToCheck(stub, {
    canonicalUrl: "https://shop.example.com/x",
    method: "GET",
    recommendation: "ALLOW",
    notInCatalog: false,
    payToFlagsCount: 0,
    fullUrlNeeded: false,
    nowMs: NOW,
  });
  assert.equal("protect_terms" in out, false);
  delete process.env.PROTECT_TERMS_ENABLED;
  delete process.env.PROTECT_TERMS_FETCH_ENABLED;
});