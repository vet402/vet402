// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/trust-layer-p1-4-openapi-blend-fields.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { handleFind } from "@/lib/find/find-handler";
import type { FindListing } from "@/lib/find/reads";

test("openapi wilson_lower_bound and protect_adjusted_lower_bound match D04 plain blend-on find", async () => {
  const spec = readFileSync(join(process.cwd(), "docs/openapi.yaml"), "utf8");
  const wilson = spec.match(/wilson_lower_bound:\n\s+type: number\n\s+description: ([^\n]+)/);
  const adjusted = spec.match(/protect_adjusted_lower_bound:\n\s+type: number\n\s+description: ([^\n]+)/);
  assert.ok(wilson, "openapi find alternative wilson_lower_bound description");
  assert.ok(adjusted, "openapi find alternative protect_adjusted_lower_bound description");
  assert.equal(/discovery filter is active/.test(wilson![1]!), false);
  assert.match(wilson![1]!, /when the Protect ranking filters are on \(off by default\)/);
  assert.match(wilson![1]!, /no discovery filter|plain find|without a discovery filter/);
  assert.match(adjusted![1]!, /wilson_lower_bound/);
  assert.match(adjusted![1]!, /when the Protect ranking filters are on \(off by default\)/);

  const prev = process.env.PROTECT_RANKING_BLEND_ENABLED;
  process.env.PROTECT_RANKING_BLEND_ENABLED = "true";
  try {
    const listing: FindListing = {
      resourceKey: "a.example/v1/search",
      url: "https://a.example/v1/search",
      description: "Search the web",
      observatoryId: "00000000-0000-4000-8000-000000000001",
      network: "eip155:8453",
      priceAsset: null, priceAmount: "10000",
      delivered30d: 10,
      paidAttempts30d: 12,
      resultUnseen30d: 0,
      lastAttemptAt: "2026-12-01T00:00:00.000Z",
    };
    const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=search"), {
      findAlternatives: async () => ({ fetchedAt: new Date().toISOString(), listings: [listing] }),
      db: null,
    });
    assert.equal(res.status, 200);
    const alt = ((await res.json()) as { alternatives: Record<string, unknown>[] }).alternatives[0]!;
    assert.equal("wilson_lower_bound" in alt, true);
    assert.equal("protect_adjusted_lower_bound" in alt, true);
  } finally {
    if (prev === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
    else process.env.PROTECT_RANKING_BLEND_ENABLED = prev;
  }
});
