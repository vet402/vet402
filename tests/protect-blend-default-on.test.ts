// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-blend-default-on.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { protectRankingBlendEnabled } from "@/lib/protect/config";
import { handleFind } from "@/lib/find/find-handler";
import type { FindListing } from "@/lib/find/reads";
import { findSellers } from "@/lib/mcp/tools";
import { FIND_DISCOVERY_FILTER_REASON_CODE } from "@/lib/find/find-discovery-query";

const saved: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(saved)) delete saved[k];
});

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

const fetchedAt = "2026-12-18T12:00:00.000Z";

function listing(host: string, tags?: string[]): FindListing {
  return {
    resourceKey: `${host}/v1/search`.toLowerCase(),
    url: `https://${host}/v1/search`,
    description: "Search the web",
    observatoryId: "00000000-0000-4000-8000-000000000001",
    network: "eip155:8453",
    priceAmount: "10000",
    delivered30d: 15,
    paidAttempts30d: 18,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-01T00:00:00.000Z",
    capabilityTags: tags,
  };
}

test("PROTECT_RANKING_BLEND_ENABLED defaults to true when unset", () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", undefined);
  assert.equal(protectRankingBlendEnabled(), true);
});

test("default on: REST find accepts protect_supported and capability_tags", async () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", undefined);
  setEnv("DATABASE_URL", undefined);
  const pool = [listing("a.example", ["web-search"])];
  const deps = {
    findAlternatives: async () => ({ fetchedAt, listings: pool }),
    db: null,
    protectRegistrationForRequest: async () => ({ registry: { ok: true as const, active: new Map() } }),
  };
  const filtered = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=search&protect_supported=true"),
    deps,
  );
  assert.notEqual(filtered.status, 400);
  if (filtered.status === 400) {
    const body = await filtered.json();
    assert.notEqual(body.reason_code, FIND_DISCOVERY_FILTER_REASON_CODE);
  }

  const tagged = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=search&capability_tags=web-search"),
    deps,
  );
  assert.equal(tagged.status, 200);
  const taggedBody = await tagged.json();
  assert.equal(taggedBody.alternatives[0]?.capability_tags?.includes("web-search"), true);
});

test("default on: MCP find accepts protect_supported and capability_tags", async () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", undefined);
  const pool = [listing("a.example", ["web-search"])];
  const deps = {
    findAlternatives: async () => ({ fetchedAt, listings: pool }),
    findUntested: async () => [],
    db: null,
    loadProtectRegistryForSellers: async () => ({ ok: true, active: new Map() }),
  };
  const protect = await findSellers(deps as never, { query: "search", protect_supported: true });
  assert.notEqual(protect, FIND_DISCOVERY_FILTER_REASON_CODE);
  const tags = await findSellers(deps as never, { query: "search", capability_tags: ["web-search"] });
  assert.notEqual(tags, FIND_DISCOVERY_FILTER_REASON_CODE);
  assert.notEqual(tags, "invalid_capability_tag");
});

test("explicit false still rejects protect_supported on REST and MCP", async () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "false");
  const pool = [listing("a.example")];
  const deps = {
    findAlternatives: async () => ({ fetchedAt, listings: pool }),
    db: null,
  };
  const filtered = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=search&protect_supported=true"),
    deps,
  );
  assert.equal(filtered.status, 400);
  const body = await filtered.json();
  assert.equal(body.reason_code, FIND_DISCOVERY_FILTER_REASON_CODE);

  const mcpFiltered = await findSellers(
    { findAlternatives: async () => ({ fetchedAt, listings: pool }), findUntested: async () => [] } as never,
    { query: "search", protect_supported: true },
  );
  assert.equal(mcpFiltered, FIND_DISCOVERY_FILTER_REASON_CODE);
});
