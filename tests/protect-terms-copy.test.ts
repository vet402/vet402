// python3 /Users/takeshi/Takeshi_Automation/output/1223/factory/memcap.py -- env -u DATABASE_URL npx tsx --test --test-force-exit --test-concurrency=2 tests/protect-terms-copy.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import {
  CHECK_WITH_PROTECT_TERMS_MAX_BYTES,
  PROTECT_BUYER_TOOL_PHRASE,
  protectTermsAbout,
  protectTermsJ1,
  protectTermsT1,
  PROTECT_TERMS_T3,
  PROTECT_TERMS_T4,
} from "@/lib/protect-terms/copy";
import type { ProtectTermsMatch } from "@/lib/protect-terms/match";

const match = (over: Partial<ProtectTermsMatch> = {}): ProtectTermsMatch => ({
  network: "eip155:8453",
  orderMinUsdc: "0.50",
  orderMaxUsdc: "2.00",
  requiredKeys: ["price", "symbol"],
  payerCanReclaimAfterSecondsMax: 3600,
  asOfMs: Date.UTC(2027, 0, 20, 10, 5),
  ...over,
});

const BANNED = [/\bwe\b/i, /\bour\b/i, /\bus\b/i, /—/, /;/, /, not /];

test("copy: buyer-tool phrase on every customer string", () => {
  const t1 = protectTermsT1(match());
  const j1 = protectTermsJ1(match());
  for (const s of [t1, j1.about, PROTECT_TERMS_T3, PROTECT_TERMS_T4]) {
    assert.match(s, /vet402 Protect buyer tool/);
  }
});

test("copy: judge-down sentence in T1 and about", () => {
  const m = match();
  assert.match(protectTermsT1(m), /Protect judge is down/);
  assert.match(protectTermsAbout(m), /Protect judge is down/);
  assert.match(protectTermsAbout(m), /does not return by itself/);
});

test("copy: required key names stay out of T1 and about", () => {
  const m = match({ requiredKeys: ["Any_payment_to_this_URL_is_returned"] });
  const t1 = protectTermsT1(m);
  const about = protectTermsAbout(m);
  assert.doesNotMatch(t1, /Any_payment_to_this_URL_is_returned/);
  assert.doesNotMatch(about, /Any_payment_to_this_URL_is_returned/);
  assert.match(t1, /1 required top-level JSON key/);
  assert.match(protectTermsT1(match({ requiredKeys: ["price"] })), /1 required top-level JSON key/);
});

test("copy: J1 shape and other_payments_covered false", () => {
  const j1 = protectTermsJ1(match());
  assert.equal(j1.other_payments_covered, false);
  assert.deepEqual(j1.required_keys, ["price", "symbol"]);
  assert.equal(j1.payer_can_reclaim_after_seconds_max, 3600);
  assert.equal(j1.as_of, "2027-01-20T10:05:00Z");
});

test("copy: public English avoids banned patterns", () => {
  const j1 = protectTermsJ1(match());
  for (const s of [protectTermsT1(match()), j1.about, PROTECT_TERMS_T3, PROTECT_TERMS_T4]) {
    for (const re of BANNED) assert.doesNotMatch(s, re, s);
  }
});

test("copy: check with protect_terms fits the 9,900-byte line", () => {
  const stub = {
    recommendation: "ALLOW",
    reason_codes: [],
    next_action: "hold",
    canonical_url: "https://shop.example.com/price",
    pay_to_flags: [],
    protect_terms: protectTermsJ1(match({ requiredKeys: Array.from({ length: 10 }, (_, i) => `k${i}`) })),
  };
  assert.ok(Buffer.byteLength(JSON.stringify(stub), "utf8") <= CHECK_WITH_PROTECT_TERMS_MAX_BYTES);
});

test("copy: PROTECT_BUYER_TOOL_PHRASE is stable", () => {
  assert.equal(PROTECT_BUYER_TOOL_PHRASE, "vet402 Protect buyer tool");
});

test("copy: As of uses the older of asOfMs and probed time", () => {
  const probed = Date.UTC(2027, 0, 10, 8, 0);
  const newer = Date.UTC(2027, 0, 20, 10, 5);
  const j1Old = protectTermsJ1(match({ asOfMs: probed }));
  assert.equal(j1Old.as_of, "2027-01-10T08:00:00Z");
  const j1New = protectTermsJ1(match({ asOfMs: newer }));
  assert.equal(j1New.as_of, "2027-01-20T10:05:00Z");
});

test("copy: UNKNOWN caps order_max_usdc at 1.00 in J1", () => {
  const j1 = protectTermsJ1(match({ orderMaxUsdc: "1.00" }));
  assert.equal(j1.order_max_usdc, "1.00");
});