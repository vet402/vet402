// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/trust-layer-p1-4-protect-registry.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { isListingProtectSupported } from "@/lib/protect/seller-origins";
import { nextAfterFind } from "@/lib/discovery/next-action";
import { inferCapabilityTags } from "@/lib/discovery/infer-capability-tags";

test("protect_supported requires signed registry origin and matching pay_to", () => {
  const payTo = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
  const registry = {
    ok: true as const,
    active: new Map([["api.exa.ai", payTo]]),
  };
  assert.equal(
    isListingProtectSupported(registry, "https://api.exa.ai/search", payTo),
    true,
  );
  assert.equal(
    isListingProtectSupported(registry, "https://evil.example/x", payTo),
    false,
  );
  assert.equal(
    isListingProtectSupported(registry, "https://api.exa.ai/search", "0x0000000000000000000000000000000000000001"),
    false,
  );
});

test("nextAfterFind passes caller query and top seller url", () => {
  const empty = nextAfterFind({ hasSellers: false, query: "kyc vendor" });
  assert.deepEqual(empty.mcp_args, { query: "kyc vendor" });
  const one = nextAfterFind({
    hasSellers: true,
    query: "search",
    topSellerUrl: "https://a.example/v1",
  });
  assert.deepEqual(one.mcp_args, { url: "https://a.example/v1" });
});

test("capability_tags: feedback description does not infer web-search from research substring", () => {
  const tags = inferCapabilityTags("https://research.example/v1", "feedback form");
  assert.equal(tags.includes("web-search"), false);
  assert.equal(tags.includes("news-feed"), false);
});