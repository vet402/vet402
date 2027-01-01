// python3 /Users/takeshi/Takeshi_Automation/output/1223/factory/memcap.py -- env -u DATABASE_URL npx tsx --test --test-force-exit --test-concurrency=2 tests/protect-terms-find.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import { mcpFindDiscoveryBlendEnabled, parseFindDiscoveryOptions } from "@/lib/find/find-discovery-query";
import { findListingVerdict, isSubsequence } from "@/lib/protect-terms/find-filter";
import { FIND_NONE_WITH_PROTECT_TERMS } from "@/lib/protect-terms/copy";
import { MAX_STRUCTURED_BYTES, fitBudget } from "@/lib/mcp/tools";

test("find verdict mapping", () => {
  assert.equal(findListingVerdict({ recommendation: "ALLOW", pay_to_flags: ["payee_mismatch"] }).payToFlags, 1);
  assert.equal(findListingVerdict({ recommendation: "BLOCK", pay_to_flags: [] }).recommendation, "BLOCK");
  assert.equal(findListingVerdict({ recommendation: "BLOCK", pay_to_flags: [] }).payToFlags, 0);
});

test("find: TERMS on allows protect_supported without blend", () => {
  delete process.env.PROTECT_RANKING_BLEND_ENABLED;
  process.env.PROTECT_TERMS_ENABLED = "true";
  const p = parseFindDiscoveryOptions(new URLSearchParams("protect_supported=true"));
  assert.equal(p.ok, true);
  if (p.ok) {
    assert.equal(p.options.protectSupportedFilter, true);
    assert.equal(p.options.filterActive, true);
    assert.equal(p.options.extended, false);
  }
  delete process.env.PROTECT_TERMS_ENABLED;
});

test("find: blend on keeps extended when TERMS on and only protect_supported", () => {
  process.env.PROTECT_RANKING_BLEND_ENABLED = "true";
  process.env.PROTECT_TERMS_ENABLED = "true";
  const p = parseFindDiscoveryOptions(new URLSearchParams("protect_supported=true"));
  assert.equal(p.ok, true);
  if (p.ok) {
    assert.equal(p.options.extended, true);
    assert.equal(p.options.protectSupportedFilter, true);
  }
  delete process.env.PROTECT_RANKING_BLEND_ENABLED;
  delete process.env.PROTECT_TERMS_ENABLED;
});

test("find: capability_tags still needs blend when TERMS on", () => {
  delete process.env.PROTECT_RANKING_BLEND_ENABLED;
  process.env.PROTECT_TERMS_ENABLED = "true";
  const p = parseFindDiscoveryOptions(new URLSearchParams("protect_supported=true&capability_tags=weather"));
  assert.equal(p.ok, false);
  if (!p.ok) assert.equal(p.error, "discovery_filter_unavailable");
  delete process.env.PROTECT_TERMS_ENABLED;
});

test("find: discovery four combinations", () => {
  const cases: Array<{ blend: boolean; terms: boolean; protect: string; extended?: boolean; ok?: boolean }> = [
    { blend: false, terms: false, protect: "", ok: true, extended: false },
    { blend: true, terms: false, protect: "true", extended: true, ok: true },
    { blend: false, terms: true, protect: "true", extended: false, ok: true },
    { blend: true, terms: true, protect: "true", extended: true, ok: true },
  ];
  for (const c of cases) {
    if (c.blend) process.env.PROTECT_RANKING_BLEND_ENABLED = "true";
    else delete process.env.PROTECT_RANKING_BLEND_ENABLED;
    if (c.terms) process.env.PROTECT_TERMS_ENABLED = "true";
    else delete process.env.PROTECT_TERMS_ENABLED;
    const params = new URLSearchParams();
    if (c.protect) params.set("protect_supported", c.protect);
    const p = parseFindDiscoveryOptions(params);
    assert.equal(p.ok, true, JSON.stringify(c));
    if (p.ok && c.extended !== undefined) assert.equal(p.options.extended, c.extended, JSON.stringify(c));
  }
  delete process.env.PROTECT_RANKING_BLEND_ENABLED;
  delete process.env.PROTECT_TERMS_ENABLED;
});

test("find: zero-match reason text", () => {
  assert.equal(FIND_NONE_WITH_PROTECT_TERMS.reason, "none_with_protect_terms");
  assert.equal(
    FIND_NONE_WITH_PROTECT_TERMS.message,
    "No seller vet402 lists for this job has current vet402 Protect terms on record. Leave protect_supported out to see the others. Protect covers only orders paid with the vet402 Protect buyer tool, at any seller.",
  );
});

test("find: subsequence helper keeps order", () => {
  const full = ["a", "b", "c", "d"];
  assert.equal(isSubsequence(["a", "c"], full, (x, y) => x === y), true);
  assert.equal(isSubsequence(["c", "a"], full, (x, y) => x === y), false);
});

test("find: MCP row fits 7,000 bytes after protect_terms on each seller", () => {
  const protectRow = {
    other_payments_covered: false as const,
    network: "eip155:8453",
    order_min_usdc: "0.50",
    order_max_usdc: "2.00",
    required_keys: ["price", "symbol"],
  };
  const sellers = Array.from({ length: 40 }, (_, i) => ({
    url: `https://seller-${i}.example.com/api`,
    seller_description: "x".repeat(400),
    text_source: "seller" as const,
    price_usd: 1,
    network: "eip155:8453",
    delivered_30d: 1,
    paid_attempts_30d: 1,
    result_unseen_30d: 0,
    delivered_rate_pct: 100,
    wilson_lower_bound: 0.5,
    last_attempt_at: "2027-01-01T00:00:00Z",
    record_url: "https://vet402.com/r/x",
    protect_terms: protectRow,
    call_with: { method: "GET" },
  }));
  const fitted = fitBudget(
    { query: "weather", sellers, untested: [], method_url: "m", rate_formula: "f", rules_version: "v", as_of: "2027-01-01T00:00:00Z", truncated: false },
    ["sellers", "untested"],
  );
  assert.ok(Buffer.byteLength(JSON.stringify(fitted), "utf8") <= MAX_STRUCTURED_BYTES);
});

test("find: mcp blend flag reader", () => {
  delete process.env.PROTECT_RANKING_BLEND_ENABLED;
  assert.equal(mcpFindDiscoveryBlendEnabled(), false);
  process.env.PROTECT_RANKING_BLEND_ENABLED = "true";
  assert.equal(mcpFindDiscoveryBlendEnabled(), true);
  delete process.env.PROTECT_RANKING_BLEND_ENABLED;
});