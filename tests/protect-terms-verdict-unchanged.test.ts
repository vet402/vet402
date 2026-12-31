// python3 /Users/takeshi/Takeshi_Automation/output/1223/factory/memcap.py -- env -u DATABASE_URL npx tsx --test --test-force-exit --test-concurrency=2 tests/protect-terms-verdict-unchanged.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import { attachProtectTermsToCheck } from "@/lib/protect-terms/attach";

const base = {
  recommendation: "WARN" as const,
  reason_codes: ["l0_unverified"],
  next_action: "Ask a person before you pay.",
  reasons: [{ code: "l0_unverified", text: "x", effect: "cap", max_recommendation: "WARN", evidence_status: "ok", evidence: [] }],
  canonical_url: "https://shop.example.com/price",
  method: "GET",
  not_in_catalog: false,
};

test("verdict unchanged: ENABLED on but no match adds no protect_terms", async () => {
  process.env.PROTECT_TERMS_ENABLED = "true";
  process.env.PROTECT_TERMS_FETCH_ENABLED = "true";
  const body = { ...base };
  const out = await attachProtectTermsToCheck(body, {
    canonicalUrl: base.canonical_url,
    method: base.method,
    recommendation: base.recommendation,
    notInCatalog: false,
    payToFlagsCount: 0,
    fullUrlNeeded: false,
  });
  assert.equal(out.recommendation, base.recommendation);
  assert.deepEqual(out.reason_codes, base.reason_codes);
  assert.equal(out.next_action, base.next_action);
  assert.equal("protect_terms" in out, false);
  delete process.env.PROTECT_TERMS_ENABLED;
  delete process.env.PROTECT_TERMS_FETCH_ENABLED;
});