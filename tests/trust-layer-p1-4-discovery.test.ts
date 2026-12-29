// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/trust-layer-p1-4-discovery.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { agentCardForSettled } from "@/lib/a2a/agent-card";
import { validateCapabilityTagsInput, CAPABILITY_TAGS_V1 } from "@/lib/discovery/capability-tags";
import { protectPayFunnelEnabled } from "@/lib/discovery/config";
import { nextAfterCheck } from "@/lib/discovery/next-action";
import { rankFindAlternatives } from "@/lib/find/rank";
import type { FindListing } from "@/lib/find/reads";
import { handleFind } from "@/lib/find/find-handler";
import { readFileSync } from "node:fs";

test("capability_tags: unknown tag is rejected", () => {
  const bad = validateCapabilityTagsInput(["web-search", "not-a-real-tag"]);
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.equal(JSON.stringify(bad).includes("not-a-real-tag"), false);
    assert.equal(bad.unknown_count, 1);
  }
  const ok = validateCapabilityTagsInput(["weather", "web-search"]);
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(ok.tags, ["weather", "web-search"]);
});

test("capability_tags: vocabulary has 16 entries", () => {
  assert.equal(CAPABILITY_TAGS_V1.length, 16);
});

test("agent-card preserves find and check skills and appends trust funnel skills", () => {
  const card = agentCardForSettled(17_000);
  assert.deepEqual(card.defaultInputModes, ["text/plain"]);
  const ids = card.skills.map((s) => s.id);
  assert.deepEqual(ids.slice(0, 2), ["find", "check"]);
  assert.deepEqual(ids.slice(2), ["safe_pay_plan"]);
  const find = card.skills[0]!;
  const check = card.skills[1]!;
  assert.match(find.description, /^Which x402 API will actually deliver for this task\?/);
  assert.match(check.description, /^Did this x402 seller deliver when vet402 paid it\?/);
});

test("rank: relevance stays first; protect tie-break only after fit score when blend enabled", () => {
  const base = (key: string, delivered: number, attempts: number): FindListing => ({
    resourceKey: key,
    url: `https://${key}.example/v1`,
    description: "Search the web",
    observatoryId: "00000000-0000-4000-8000-000000000001",
    network: "eip155:8453",
    priceAsset: null, priceAmount: "10000",
    delivered30d: delivered,
    paidAttempts30d: attempts,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-01T00:00:00.000Z",
  });
  const pool = [base("a", 15, 18), base("b", 15, 18)];
  const job = { actions: ["search"], objects: [] as string[] };
  const blended: import("@/lib/find/rank").ProtectFindRanking = {
    enabled: true,
    lowerBoundFor: (s) => (s.resourceKey === "b" ? 0.95 : 0.2),
    protectSupportedFor: (s) => s.resourceKey === "b",
  };
  const ranked = rankFindAlternatives(pool, null, 2, job, blended);
  assert.equal(ranked.alternatives[0]?.resourceKey, "b");
});

test("protect_pay funnel default off: ALLOW + protect seller still plans standard pay", () => {
  const prev = process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED;
  delete process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED;
  assert.equal(protectPayFunnelEnabled(), false);
  const na = nextAfterCheck({
    recommendation: "ALLOW",
    notInCatalog: false,
    url: "https://api.exa.ai/search",
    protectSupported: true,
  });
  assert.equal(na.action_kind, "call_mcp_tool");
  assert.equal(na.mcp_tool, "safe_pay_plan");
  assert.equal(na.protect_recommended, false);
  if (prev !== undefined) process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = prev;
});

test("next_action schema file is published", () => {
  const raw = readFileSync("public/schemas/next_action.v1.json", "utf8");
  assert.match(raw, /next_action\.v1/);
});

function listingForRank(key: string, delivered: number, attempts: number, lastAt?: string): FindListing {
  return {
    resourceKey: key,
    url: `https://${key}.example/v1/search`,
    description: "Search the web",
    observatoryId: "00000000-0000-4000-8000-000000000001",
    network: "eip155:8453",
    priceAsset: null, priceAmount: "10000",
    delivered30d: delivered,
    paidAttempts30d: attempts,
    resultUnseen30d: 0,
    lastAttemptAt: lastAt ?? "2026-12-01T00:00:00.000Z",
  };
}

/** origin/main と同じ Wilson-only 順位（blend off・protect 引数なし）。 */
test("rank off: Wilson order matches origin/main legacy sort", () => {
  const pool = [listingForRank("b", 15, 18), listingForRank("a", 9, 10)];
  const mainOrder = rankFindAlternatives(pool, null, 2, null, null);
  assert.deepEqual(mainOrder.alternatives.map((s) => s.resourceKey), ["b", "a"]);
});

/** 同点は resourceKey の辞書順（origin/main の cmpListing と同じ）。 */
test("rank off: Wilson tie breaks on resourceKey localeCompare", () => {
  const pool = [listingForRank("b.example/v1/search", 15, 18), listingForRank("a.example/v1/search", 15, 18)];
  const job = { actions: ["search"], objects: [] as string[] };
  const ranked = rankFindAlternatives(pool, null, 2, job, null);
  assert.deepEqual(ranked.alternatives.map((s) => s.resourceKey), ["a.example/v1/search", "b.example/v1/search"]);
});

test("rank off: disabled protect ranking hook does not reorder Wilson ties (main parity)", () => {
  const pool = [listingForRank("a", 15, 18), listingForRank("b", 15, 18)];
  const job = { actions: ["search"], objects: [] as string[] };
  const legacy = rankFindAlternatives(pool, null, 2, job, null);
  const withDisabled = rankFindAlternatives(pool, null, 2, job, {
    enabled: false,
    lowerBoundFor: () => 0.99,
    protectSupportedFor: () => true,
  });
  assert.deepEqual(
    legacy.alternatives.map((s) => s.resourceKey),
    withDisabled.alternatives.map((s) => s.resourceKey),
  );
  assert.equal(legacy.alternatives[0]?.resourceKey, "a");
});

test("GET /api/v1/find with blend off omits P1-4 alternative fields", async () => {
  const prev = process.env.PROTECT_RANKING_BLEND_ENABLED;
  process.env.PROTECT_RANKING_BLEND_ENABLED = "false";
  const listing: FindListing = {
    resourceKey: "a.example/v1/web-search",
    url: "https://a.example/v1/web-search",
    description: "Search the web",
    observatoryId: "00000000-0000-4000-8000-000000000001",
    network: "eip155:8453",
    priceAsset: null, priceAmount: "10000",
    delivered30d: 10,
    paidAttempts30d: 12,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-01T00:00:00.000Z",
    capabilityTags: ["web-search"],
  };
  const deps = {
    findAlternatives: async () => ({ fetchedAt: new Date().toISOString(), listings: [listing] }),
    db: null,
  };
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=search"), deps);
  assert.equal(res.status, 200);
  const body = await res.json();
  const alt = body.alternatives[0] as Record<string, unknown>;
  assert.ok(alt);
  assert.equal("protect_supported" in alt, false);
  assert.equal("capability_tags" in alt, false);
  assert.equal("wilson_lower_bound" in alt, false);
  const withDiscovery = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=search&capability_tags=web-search&protect_supported=true"),
    deps,
  );
  assert.equal(withDiscovery.status, 400);
  const withBody = await withDiscovery.json();
  assert.equal(withBody.reason_code, "protect_ranking_blend_disabled");
  if (prev === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
  else process.env.PROTECT_RANKING_BLEND_ENABLED = prev;
});

test("GET /api/v1/find with blend off rejects invalid capability_tags", async () => {
  const prev = process.env.PROTECT_RANKING_BLEND_ENABLED;
  process.env.PROTECT_RANKING_BLEND_ENABLED = "false";
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=search&capability_tags=not-listed"),
    { findAlternatives: async () => ({ fetchedAt: new Date().toISOString(), listings: [] }), db: null },
  );
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.reason_code, "protect_ranking_blend_disabled");
  if (prev === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
  else process.env.PROTECT_RANKING_BLEND_ENABLED = prev;
});

test("GET /api/v1/find rejects unknown capability_tags when blend is on", async () => {
  const prev = process.env.PROTECT_RANKING_BLEND_ENABLED;
  process.env.PROTECT_RANKING_BLEND_ENABLED = "true";
  try {
    const res = await handleFind(
      new Request("https://vet402.com/api/v1/find?q=search&capability_tags=not-listed"),
      { findAlternatives: async () => ({ fetchedAt: new Date().toISOString(), listings: [] }), db: null },
    );
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "invalid_capability_tag");
    assert.match(body.allowlist_url, /capability-tags/);
  } finally {
    if (prev === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
    else process.env.PROTECT_RANKING_BLEND_ENABLED = prev;
  }
});