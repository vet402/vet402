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
  if (!bad.ok) assert.ok(bad.unknown.includes("not-a-real-tag"));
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
  assert.deepEqual(ids.slice(2), ["agent_trust_profile", "safe_pay_plan"]);
  const find = card.skills[0]!;
  const check = card.skills[1]!;
  assert.match(find.description, /^Which x402 API will actually deliver for this task\?/);
  assert.match(check.description, /^Did this x402 seller deliver when vet402 paid it\?/);
});

test("rank: relevance stays first; protect tie-break only after fit score", () => {
  const base = (key: string, delivered: number, attempts: number): FindListing => ({
    resourceKey: key,
    url: `https://${key}.example/v1`,
    description: "Search the web",
    observatoryId: "00000000-0000-4000-8000-000000000001",
    network: "eip155:8453",
    priceAmount: "10000",
    delivered30d: delivered,
    paidAttempts30d: attempts,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-01T00:00:00.000Z",
  });
  const pool = [base("a", 15, 18), base("b", 15, 18)];
  const job = { actions: ["search"], objects: [] as string[] };
  const meta = new Map([
    ["a", { protect_supported: false, protect_adjusted_lower_bound: 0.2 }],
    ["b", { protect_supported: true, protect_adjusted_lower_bound: 0.95 }],
  ]);
  const ranked = rankFindAlternatives(pool, null, 2, job, meta);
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

test("PROTECT_RANKING_BLEND_ENABLED off: rank order ignores protect meta (main parity)", () => {
  const prev = process.env.PROTECT_RANKING_BLEND_ENABLED;
  delete process.env.PROTECT_RANKING_BLEND_ENABLED;
  const base = (key: string, delivered: number, attempts: number): FindListing => ({
    resourceKey: key,
    url: `https://${key}.example/v1/search`,
    description: "Search the web",
    observatoryId: "00000000-0000-4000-8000-000000000001",
    network: "eip155:8453",
    priceAmount: "10000",
    delivered30d: delivered,
    paidAttempts30d: attempts,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-01T00:00:00.000Z",
  });
  const pool = [base("a", 15, 18), base("b", 15, 18)];
  const job = { actions: ["search"], objects: [] as string[] };
  const legacy = rankFindAlternatives(pool, null, 2, job);
  const withMeta = rankFindAlternatives(
    pool,
    null,
    2,
    job,
    new Map([["b", { protect_supported: true, protect_adjusted_lower_bound: 0.99 }]]),
  );
  assert.equal(legacy.alternatives[0]?.resourceKey, "a");
  assert.equal(withMeta.alternatives[0]?.resourceKey, "b");
  if (prev !== undefined) process.env.PROTECT_RANKING_BLEND_ENABLED = prev;
});

test("GET /api/v1/find with blend off omits P1-4 alternative fields", async () => {
  const prev = process.env.PROTECT_RANKING_BLEND_ENABLED;
  delete process.env.PROTECT_RANKING_BLEND_ENABLED;
  const listing: FindListing = {
    resourceKey: "a.example/v1/search",
    url: "https://a.example/v1/search",
    description: "Search the web",
    observatoryId: "00000000-0000-4000-8000-000000000001",
    network: "eip155:8453",
    priceAmount: "10000",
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
  const body = await res.json();
  const alt = body.alternatives[0] as Record<string, unknown>;
  assert.ok(alt);
  assert.equal("protect_supported" in alt, false);
  assert.equal("capability_tags" in alt, false);
  assert.equal("wilson_lower_bound" in alt, false);
  const extended = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=search&capability_tags=web-search"),
    {
      findAlternatives: async () => ({ fetchedAt: new Date().toISOString(), listings: [listing] }),
      db: null,
    },
  );
  assert.equal(extended.status, 200);
  const extBody = await extended.json();
  const extAlt = extBody.alternatives[0] as Record<string, unknown>;
  assert.equal(extAlt.protect_supported, false);
  assert.ok(Array.isArray(extAlt.capability_tags));
  if (prev !== undefined) process.env.PROTECT_RANKING_BLEND_ENABLED = prev;
});

test("GET /api/v1/find rejects unknown capability_tags like MCP", async () => {
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=search&capability_tags=not-listed"),
    { findAlternatives: async () => ({ fetchedAt: new Date().toISOString(), listings: [] }), db: null },
  );
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "invalid_capability_tag");
  assert.match(body.allowlist_url, /capability-tags/);
});