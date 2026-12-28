// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-blend-flag-on.test.ts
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
const REGISTERED_PAY_TO = "0x2222222222222222222222222222222222222222";

function listing(host: string, tags?: string[], payTo?: string | null): FindListing {
  return {
    resourceKey: `${host}/v1/search`.toLowerCase(),
    url: `https://${host}/v1/search`,
    description: "Search the web",
    observatoryId: `00000000-0000-4000-8000-${host.length.toString().padStart(12, "0")}`,
    network: "eip155:8453",
    priceAsset: null, priceAmount: "10000",
    payTo: payTo ?? null,
    delivered30d: host.startsWith("plain") ? 30 : 15,
    paidAttempts30d: host.startsWith("plain") ? 32 : 18,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-01T00:00:00.000Z",
    capabilityTags: tags,
  };
}

function registeredActive(): Map<string, string> {
  return new Map([
    ["protect.example", REGISTERED_PAY_TO],
    ["https://protect.example", REGISTERED_PAY_TO],
  ]);
}

test("PROTECT_RANKING_BLEND_ENABLED defaults to false when unset", () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", undefined);
  assert.equal(protectRankingBlendEnabled(), false);
});

test("flag on: REST find accepts protect_supported and capability_tags", async () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  setEnv("DATABASE_URL", undefined);
  const registered = listing("protect.example", ["web-search"], REGISTERED_PAY_TO);
  const unregistered = listing("plain.example", ["web-search"], "0x1111111111111111111111111111111111111111");
  const pool = [unregistered, registered];
  const deps = {
    findAlternatives: async () => ({ fetchedAt, listings: pool }),
    db: null,
    protectRegistrationForRequest: async () => ({ registry: { ok: true as const, active: registeredActive() } }),
  };
  const filtered = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=search&protect_supported=true"),
    deps,
  );
  assert.equal(filtered.status, 200);
  const filteredBody = await filtered.json();
  assert.deepEqual(
    (filteredBody.alternatives as { url: string; protect_supported?: boolean }[]).map((row) => row.url),
    [registered.url],
  );
  assert.equal(filteredBody.alternatives[0]?.protect_supported, true);
  assert.equal(
    (filteredBody.alternatives as { url: string }[]).some((row) => row.url === unregistered.url),
    false,
  );

  const tagged = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=search&capability_tags=web-search"),
    deps,
  );
  assert.equal(tagged.status, 200);
  const taggedBody = await tagged.json();
  assert.equal(taggedBody.alternatives[0]?.capability_tags?.includes("web-search"), true);
});

test("flag on: MCP find accepts protect_supported and capability_tags", async () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  const registered = listing("protect.example", ["web-search"], REGISTERED_PAY_TO);
  const unregistered = listing("plain.example", ["web-search"], "0x1111111111111111111111111111111111111111");
  const pool = [unregistered, registered];
  const deps = {
    findAlternatives: async () => ({ fetchedAt, listings: pool }),
    findUntested: async () => [],
    db: null,
    loadProtectRegistryForSellers: async () => ({ ok: true, active: registeredActive() }),
  };
  const protect = await findSellers(deps as never, { query: "search", protect_supported: true });
  assert.notEqual(protect, FIND_DISCOVERY_FILTER_REASON_CODE);
  assert.notEqual(typeof protect, "string");
  if (typeof protect === "string") return;
  assert.deepEqual(
    protect.sellers.map((row) => row.url),
    [registered.url],
  );
  assert.equal(protect.sellers[0]?.protect_supported, true);
  assert.equal(
    protect.sellers.some((row) => row.url === unregistered.url),
    false,
  );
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
