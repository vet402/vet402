import { test } from "node:test";
import assert from "node:assert/strict";
import { policyNetworkLines, parsePolicyIntent } from "../src/policy.ts";
import type { PresignAcceptResult } from "../src/presign.ts";

const INTENT = {
  spec: "vet402-intent-policy",
  spec_version: "draft-vet402-1",
  as_of: "2026-11-30T00:00:00.000Z",
  window_days: 30,
  method_url: "https://vet402.com/observatory/methodology",
  license: "CC-BY-4.0",
  license_url: "https://creativecommons.org/licenses/by/4.0/",
  allow_count: 1,
  intent_review: {
    naturalLanguage: "example",
    currency: "USDC",
    category: "x402-delivery-allowlist",
    hostAllowlist: ["api.example.com"],
  },
  allow: [
    {
      host: "api.example.com",
      pay_to: "0x1",
      network: "eip155:42161",
      max_amount: "10000",
      record_url: "https://vet402.com/record/example",
    },
  ],
};

test("parsePolicyIntent accepts draft envelope", () => {
  const parsed = parsePolicyIntent(INTENT);
  assert.ok(parsed);
  assert.equal(parsed!.allow_count, 1);
});

test("policyNetworkLines flags network outside allow list", () => {
  const accepts: PresignAcceptResult[] = [
    {
      index: 0,
      readable: true,
      scheme: "exact",
      network: "eip155:8453",
      asset: "0x",
      amount: "1",
      pay_to: "0x2",
      terms_match: true,
      reason_codes: [],
    },
    {
      index: 1,
      readable: true,
      scheme: "exact",
      network: "eip155:42161",
      asset: "0x",
      amount: "1",
      pay_to: "0x2",
      terms_match: true,
      reason_codes: [],
    },
  ];
  const lines = policyNetworkLines(accepts, INTENT as ReturnType<typeof parsePolicyIntent> & object);
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /eip155:8453/);
  assert.match(lines[0]!, /accept 0/);
});