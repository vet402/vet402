// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/trust-layer-p1-4-grok-r3.test.ts
import { after, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { nextAfterCheck } from "@/lib/discovery/next-action";
import { findDiscoveryExtendedActive } from "@/lib/find/find-discovery-query";
import { inferCapabilityTags } from "@/lib/discovery/infer-capability-tags";
import { handleFind } from "@/lib/find/find-handler";
import { findSellers } from "@/lib/mcp/tools";
import type { FindListing } from "@/lib/find/reads";
import {
  clearP14TrustFlags,
  ORIGIN_MAIN_HTTP_ALT_KEYS,
} from "./helpers/find-origin-main-legacy";
import { filterProtectRowsForResourceKey } from "@/lib/protect/outcomes-read";
import type { ProtectOutcomeRow } from "@/lib/protect/evidence";
import { buildFindProtectRankMeta } from "@/lib/protect/find-ranking-meta";
import { fakeDns } from "./helpers/offline-net";

// 名前引きを固定する（外の DNS に頼らない）。
after(fakeDns());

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

test("grok r3 high: funnel on ALLOW protect $0.05 uses session-batch not single-order eligible", () => {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const na = nextAfterCheck({
    recommendation: "ALLOW",
    notInCatalog: false,
    url: "https://api.example/v1",
    protectSupported: true,
    amountUsd: 0.05,
  });
  assert.equal(na.protect_recommended, true);
  assert.equal(na.action_kind, "call_sdk_protect_pay");
  assert.equal(na.sdk_call?.mode, "session-batch");
  assert.equal(na.reason_code, "eligible");
});

test("grok r3 high: funnel on ALLOW protect $9 is above_lite_max without protect_pay", () => {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const na = nextAfterCheck({
    recommendation: "ALLOW",
    notInCatalog: false,
    url: "https://api.example/v1",
    protectSupported: true,
    amountUsd: 9,
  });
  assert.equal(na.protect_recommended, false);
  assert.equal(na.action_kind, "call_standard_x402");
  assert.equal(na.reason_code, "above_lite_max");
  assert.equal(na.sdk_call, null);
});

test("grok r3 medium 4: WARN unregistered find_x402_sellers mcp_args includes query", () => {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const na = nextAfterCheck({
    recommendation: "WARN",
    notInCatalog: false,
    url: "https://api.example/v1/chat/weather",
    protectSupported: false,
  });
  assert.equal(na.action_kind, "select_alternative");
  assert.equal(na.mcp_tool, "find_x402_sellers");
  assert.ok(typeof na.mcp_args?.query === "string" && na.mcp_args.query.length > 0);
  assert.equal("protect_supported" in (na.mcp_args ?? {}), false);
});

test("grok r3 medium 3: blend alone does not activate listing filters", () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  assert.equal(findDiscoveryExtendedActive(false, 0), false);
});

test("grok r3 medium 3: blend on without filters still exposes P1-4 ranking fields (D04)", async () => {
  const restore = clearP14TrustFlags();
  process.env.PROTECT_RANKING_BLEND_ENABLED = "true";
  try {
    const listing: FindListing = {
      resourceKey: "winner.example/v1/search",
      url: "https://winner.example/v1/search",
      description: "Search the web",
      observatoryId: "00000000-0000-4000-8000-000000000001",
      network: "eip155:8453",
      priceAsset: null, priceAmount: "10000",
      delivered30d: 20,
      paidAttempts30d: 22,
      resultUnseen30d: 0,
      lastAttemptAt: "2026-12-01T00:00:00.000Z",
    };
    const http = await handleFind(new Request("https://vet402.com/api/v1/find?q=search"), {
      findAlternatives: async () => ({ fetchedAt: new Date().toISOString(), listings: [listing] }),
      db: null,
    });
    assert.equal(http.status, 200);
    const body = await http.json();
    for (const alt of body.alternatives as Record<string, unknown>[]) {
      assert.equal("wilson_lower_bound" in alt, true);
      assert.equal("protect_supported" in alt, true);
    }
  } finally {
    restore();
  }
});

test("grok r3 low 3: findSellers rejects unknown capability_tags with invalid_capability_tag", async () => {
  const prev = process.env.PROTECT_RANKING_BLEND_ENABLED;
  process.env.PROTECT_RANKING_BLEND_ENABLED = "true";
  const deps = {
    findAlternatives: async () => ({ fetchedAt: new Date().toISOString(), listings: [] }),
    findUntested: async () => [],
  } as unknown as Parameters<typeof findSellers>[0];
  const out = await findSellers(deps, { query: "weather", capability_tags: ["not-a-real-tag"] });
  assert.equal(out, "invalid_capability_tag");
  if (prev === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
  else process.env.PROTECT_RANKING_BLEND_ENABLED = prev;
});

test("grok r3 low 2: chat path segment on weather API does not infer llm-inference", () => {
  const tags = inferCapabilityTags("https://api.example/v1/chat/weather", "hourly forecast");
  assert.equal(tags.includes("llm-inference"), false);
  assert.equal(tags.includes("weather"), false);
});

function stubOutcome(origin: string, verdict: "pass" | "fail"): ProtectOutcomeRow {
  return {
    idempotencyKey: "ik",
    paymentInfoHash: "abc",
    itemIndex: null,
    lane: "live",
    amount: "1000000",
    verdict,
    reasonCodes: [],
    captureTxHash: null,
    voidTxHash: null,
    decidedAt: new Date().toISOString(),
    affiliated: false,
    origin,
    receiver: "0x1",
    chain: "eip155:8453",
  };
}

test("grok r3 medium 1: protect evidence rows are scoped per resource URL not host", () => {
  const goodKey = "https://seller.example/good".toLowerCase();
  const badKey = "https://seller.example/bad".toLowerCase();
  const all = [stubOutcome(goodKey, "pass"), stubOutcome(badKey, "fail"), stubOutcome(badKey, "fail")];
  const goodRows = filterProtectRowsForResourceKey(all, goodKey);
  const badRows = filterProtectRowsForResourceKey(all, badKey);
  assert.equal(goodRows.length, 1);
  assert.equal(badRows.length, 2);
  assert.notEqual(goodRows.length, all.length);
});

test("grok r3 medium 2: buildFindProtectRankMeta uses resource-scoped loader not host-wide SQL", async () => {
  const calls: string[] = [];
  const db = {
    execute: async (q: { queryChunks?: { value: string[] }[] }) => {
      const text = JSON.stringify(q);
      calls.push(text);
      return [];
    },
  };
  const payTo = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
  const registry = { ok: true as const, active: new Map([["seller.example", payTo]]) };
  const listing: FindListing = {
    resourceKey: "seller.example/good",
    url: "https://seller.example/good",
    description: "x",
    observatoryId: "00000000-0000-4000-8000-000000000001",
    network: "eip155:8453",
    priceAsset: null, priceAmount: "10000",
    delivered30d: 10,
    paidAttempts30d: 12,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-01T00:00:00.000Z",
    payTo,
  };
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  await buildFindProtectRankMeta(db as never, [listing], registry);
  const joined = calls.join("\n");
  assert.match(joined, /30 days/);
  assert.doesNotMatch(joined, /ANY\(ARRAY/i);
});