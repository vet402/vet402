// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/trust-layer-p1-4-find-off-parity.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type { FindListing } from "@/lib/find/reads";
import { handleFind } from "@/lib/find/find-handler";
import { findSellers } from "@/lib/mcp/tools";
import { FIND_MAX_ALTERNATIVES } from "@/lib/find/rank";
import {
  clearP14TrustFlags,
  originMainFindUrlOrder,
  ORIGIN_MAIN_HTTP_ALT_KEYS,
  ORIGIN_MAIN_MCP_SELLER_KEYS,
} from "./helpers/find-origin-main-legacy";

let obsSeq = 0;

function listing(
  host: string,
  delivered: number,
  attempts: number,
  lastAt?: string,
  description = "Search the web",
): FindListing {
  obsSeq += 1;
  const resourceKey = `${host}/v1/search`.toLowerCase();
  return {
    resourceKey,
    url: `https://${host}/v1/search`,
    description,
    observatoryId: `00000000-0000-4000-8000-${String(obsSeq).padStart(12, "0")}`,
    network: "eip155:8453",
    priceAmount: "10000",
    delivered30d: delivered,
    paidAttempts30d: attempts,
    resultUnseen30d: 0,
    lastAttemptAt: lastAt ?? "2026-12-01T00:00:00.000Z",
  };
}

const fetchedAt = "2026-12-18T12:00:00.000Z";

function findDeps(pool: FindListing[]) {
  return {
    findAlternatives: async () => ({ fetchedAt, listings: pool }),
    db: null,
  };
}

const mcpDeps = (pool: FindListing[]) =>
  ({
    findAlternatives: async () => ({ fetchedAt, listings: pool }),
    findUntested: async () => [],
  }) as unknown as Parameters<typeof findSellers>[0];

test("flags off: Wilson rank order matches origin/main legacy (unequal scores)", async () => {
  const restore = clearP14TrustFlags();
  try {
    const pool = [listing("b.example", 15, 18), listing("a.example", 9, 10)];
    const query = "search";
    const expect = originMainFindUrlOrder(pool, query, null, FIND_MAX_ALTERNATIVES);
    assert.deepEqual(expect, ["https://b.example/v1/search", "https://a.example/v1/search"]);

    const http = await handleFind(new Request(`https://vet402.com/api/v1/find?q=${query}`), findDeps(pool));
    assert.equal(http.status, 200);
    const httpBody = await http.json();
    const httpUrls = (httpBody.alternatives as { url: string }[]).map((a) => a.url);

    const mcp = await findSellers(mcpDeps(pool), { query, limit: FIND_MAX_ALTERNATIVES });
    assert.notEqual(mcp, "invalid_query");
    if (mcp === "invalid_query") return;
    const mcpUrls = mcp.sellers.map((s) => s.url);

    assert.deepEqual(httpUrls, expect);
    assert.deepEqual(mcpUrls, expect);
  } finally {
    restore();
  }
});

test("flags off: Wilson tie rank matches origin/main (resourceKey localeCompare)", async () => {
  const restore = clearP14TrustFlags();
  try {
    const pool = [listing("b.example", 15, 18), listing("a.example", 15, 18)];
    const query = "search";
    const expect = originMainFindUrlOrder(pool, query, null, FIND_MAX_ALTERNATIVES);
    assert.deepEqual(expect, ["https://a.example/v1/search", "https://b.example/v1/search"]);

    const http = await handleFind(new Request(`https://vet402.com/api/v1/find?q=${query}`), findDeps(pool));
    const httpBody = await http.json();
    const httpUrls = (httpBody.alternatives as { url: string }[]).map((a) => a.url);

    const mcp = await findSellers(mcpDeps(pool), { query, limit: FIND_MAX_ALTERNATIVES });
    assert.notEqual(mcp, "invalid_query");
    if (mcp === "invalid_query") return;
    const mcpUrls = mcp.sellers.map((s) => s.url);

    assert.deepEqual(httpUrls, expect);
    assert.deepEqual(mcpUrls, expect);
  } finally {
    restore();
  }
});

test("flags off: GET /api/v1/find and MCP responses match origin/main field sets", async () => {
  const restore = clearP14TrustFlags();
  try {
    const pool = [listing("winner.example", 20, 22), listing("runner.example", 12, 15)];
    const query = "search";

    const http = await handleFind(new Request(`https://vet402.com/api/v1/find?q=${query}`), findDeps(pool));
    assert.equal(http.status, 200);
    const httpBody = await http.json();
    for (const alt of httpBody.alternatives as Record<string, unknown>[]) {
      assert.deepEqual(Object.keys(alt).sort(), [...ORIGIN_MAIN_HTTP_ALT_KEYS].sort());
      assert.equal("wilson_lower_bound" in alt, false);
      assert.equal("protect_supported" in alt, false);
    }

    const mcp = await findSellers(mcpDeps(pool), { query, limit: 3 });
    assert.notEqual(mcp, "invalid_query");
    if (mcp === "invalid_query") return;
    assert.equal("next_action" in mcp, false);
    for (const seller of mcp.sellers) {
      const row = seller as Record<string, unknown>;
      assert.deepEqual(Object.keys(row).sort(), [...ORIGIN_MAIN_MCP_SELLER_KEYS].sort());
      assert.equal("protect_supported" in row, false);
      assert.equal("capability_tags" in row, false);
      assert.equal("protect_adjusted_lower_bound" in row, false);
    }

    const legacyUrls = originMainFindUrlOrder(pool, query, null, 3);
    assert.deepEqual(
      (httpBody.alternatives as { url: string }[]).map((a) => a.url),
      legacyUrls,
    );
    assert.deepEqual(
      mcp.sellers.map((s) => s.url),
      legacyUrls,
    );
    const httpAlts = httpBody.alternatives as Record<string, unknown>[];
    for (let i = 0; i < httpAlts.length; i++) {
      const alt = httpAlts[i]!;
      const seller = mcp.sellers[i]! as Record<string, unknown>;
      assert.equal(alt.url, seller.url);
      assert.equal(alt.delivered_30d, seller.delivered_30d);
      assert.equal(alt.delivered_rate_pct, seller.delivered_rate_pct);
      assert.equal(alt.last_paid_test_at, seller.last_attempt_at);
    }
  } finally {
    restore();
  }
});