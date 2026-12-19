// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/trust-layer-p1-4-p14o.test.ts
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import { validateCapabilityTagsInput } from "@/lib/discovery/capability-tags";
import { checkSellerNextFields } from "@/lib/mcp/check-seller-next";
import { verdictNextStep } from "@/lib/decision/verdict-next-step";
import {
  findDiscoveryExtendedActive,
  mcpFindDiscoveryExtended,
  parseFindDiscoveryOptions,
} from "@/lib/find/find-discovery-query";
import {
  findAlternativesSql,
  findListingFromRow,
  readFindAlternatives,
  type FindAlternativesReadContext,
  type FindListing,
} from "@/lib/find/reads";
import { handleFind } from "@/lib/find/find-handler";
import { findSellers } from "@/lib/mcp/tools";
import type { FoundListing } from "@/lib/mcp/reads";
import { findUntestedSql, foundListingFromRow } from "@/lib/mcp/reads";
import { jcsSerialize } from "@/lib/signing/jcs";
import {
  REGISTRY_SNAPSHOT_TYPE,
  resetProtectRegistryCacheForTests,
} from "@/lib/protect/registry-snapshot";
import type { McpDeps } from "@/lib/mcp/tools";

const saved: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(saved)) delete saved[k];
  resetProtectRegistryCacheForTests();
});

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function flagsBlendOn() {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", undefined);
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", undefined);
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
}

function flagsBothOn() {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  setEnv("PROTECT_RANKING_BLEND_ENABLED", undefined);
}

const PAY_TO = "0x1111111111111111111111111111111111111111";
const NOW = "2026-12-18T12:00:00.000Z";

function installRegistry(origins: string[]) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const asOf = Math.floor(Date.now() / 1000);
  const body = {
    type: REGISTRY_SNAPSHOT_TYPE,
    asOf,
    items: origins.map((origin) => ({ origin, deliveryKey: PAY_TO, declarations: [] })),
  };
  const sig = edSign(null, Buffer.from(jcsSerialize(body), "utf8"), privateKey).toString("hex");
  const snap = { ...body, signature: `0x${sig}` };
  const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  setEnv("PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY", `0x${der.subarray(der.length - 32).toString("hex")}`);
  setEnv("PROTECT_REGISTRY_SNAPSHOT_JSON", JSON.stringify(snap));
  resetProtectRegistryCacheForTests();
}

function sqlRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "00000000-0000-4000-8000-00000000000a",
    resource_key: "weather.example/v1/forecast",
    resource_url: "https://weather.example/v1/forecast",
    description: "Weather forecast",
    price_amount: "10000",
    pay_to: PAY_TO,
    network: "eip155:8453",
    method: "GET",
    delivered_30d: 15,
    paid_attempts_30d: 18,
    result_unseen_30d: 0,
    last_attempt_at: "2026-12-01T00:00:00.000Z",
    capability_tags: ["weather"],
    ...overrides,
  };
}

function listing(host: string, delivered: number, attempts: number, tags?: string[]): FindListing {
  return {
    resourceKey: `${host}/v1/search`.toLowerCase(),
    url: `https://${host}/v1/search`,
    description: "Search the web",
    observatoryId: host.startsWith("a")
      ? "00000000-0000-4000-8000-00000000000a"
      : "00000000-0000-4000-8000-00000000000b",
    network: "eip155:8453",
    priceAmount: "10000",
    delivered30d: delivered,
    paidAttempts30d: attempts,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-01T00:00:00.000Z",
    payTo: PAY_TO,
    capabilityTags: tags,
  };
}

function mcpDeps(pool: FindListing[], untested: FoundListing[] = []): McpDeps {
  return {
    findAlternatives: async () => ({ fetchedAt: NOW, listings: pool }),
    findUntested: async () => untested,
  } as unknown as McpDeps;
}

test("p14o high1: protect_supported alone reads tag table and returns operator tags", async () => {
  flagsBlendOn();
  installRegistry(["weather.example"]);
  let sawTagTableSql = false;
  const failIfNoTagsCtx = (ctx?: FindAlternativesReadContext) => {
    assert.equal(ctx?.requireCapabilityTagsTable, true, "extended find must require the tag table");
  };
  const db = {
    execute: async (query: unknown) => {
      const dialect = new PgDialect();
      const { sql: text } = dialect.sqlToQuery(query as never);
      if (text.includes("x402_endpoint_capability_tags")) sawTagTableSql = true;
      return { rows: [sqlRow()] };
    },
  };
  const readWithCtx = (like: string, limit: number, ctx?: FindAlternativesReadContext) => {
    failIfNoTagsCtx(ctx);
    return readFindAlternatives(db as never, like, { limit, minDeliveredPct: 80, windowDays: 30, ...ctx });
  };
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=weather&protect_supported=true"),
    { findAlternatives: readWithCtx, db: null },
  );
  assert.equal(sawTagTableSql, true);
  assert.equal(res.status, 200);
  const body = await res.json();
  const alt = (body.alternatives as { capability_tags: string[] }[])[0];
  assert.deepEqual(alt?.capability_tags, ["weather"]);

  const mcp = await findSellers(
    {
      findAlternatives: readWithCtx,
      findUntested: async (_like: string, ctx?: FindAlternativesReadContext) => {
        failIfNoTagsCtx(ctx);
        return [];
      },
    } as unknown as McpDeps,
    { query: "weather", protect_supported: true },
  );
  assert.notEqual(typeof mcp, "string");
  if (typeof mcp === "string") return;
  assert.deepEqual(mcp.sellers[0]?.capability_tags, ["weather"]);
});

test("p14o medium 1: find SQL reads operator capability tags and tagged search is not empty", async () => {
  flagsBlendOn();
  const dialect = new PgDialect();
  const { sql: text } = dialect.sqlToQuery(
    findAlternativesSql("%weather%", { limit: 20, minDeliveredPct: 80, windowDays: 30 }),
  );
  const { sql: noTags } = dialect.sqlToQuery(
    findAlternativesSql("%weather%", { limit: 20, minDeliveredPct: 80, windowDays: 30 }, false),
  );
  assert.match(text, /x402_endpoint_capability_tags/);
  assert.doesNotMatch(noTags, /x402_endpoint_capability_tags/);
  assert.match(text, /use_bucket/);
  assert.match(text, /capability_tags/);

  const mapped = findListingFromRow(sqlRow());
  assert.deepEqual(mapped.capabilityTags, ["weather"]);

  const untagged = findListingFromRow(sqlRow({ capability_tags: [], resource_url: "https://plain.example/v1/forecast", resource_key: "plain.example/v1/forecast", id: "00000000-0000-4000-8000-00000000000b" }));
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=weather&capability_tags=weather"),
    {
      findAlternatives: async () => ({ fetchedAt: NOW, listings: [mapped, untagged] }),
      db: null,
    },
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  const urls = (body.alternatives as { url: string }[]).map((row) => row.url);
  assert.equal(urls.length > 0, true);
  assert.equal(urls.includes("https://weather.example/v1/forecast"), true);
  assert.equal(urls.includes("https://plain.example/v1/forecast"), false);

  const mcp = await findSellers(mcpDeps([mapped, untagged]), {
    query: "weather",
    capability_tags: ["weather"],
  });
  assert.notEqual(mcp, "invalid_query");
  assert.notEqual(mcp, "invalid_capability_tag");
  if (typeof mcp === "string") return;
  assert.equal(mcp.sellers.length > 0, true);
  assert.equal(mcp.sellers[0]?.url, "https://weather.example/v1/forecast");
});

test("p14o medium 2: non-filtering discovery values match the no-argument ranking and body", async () => {
  flagsBlendOn();
  assert.equal(findDiscoveryExtendedActive(false, 0), false);
  assert.equal(mcpFindDiscoveryExtended({ protect_supported: false }), false);
  assert.equal(mcpFindDiscoveryExtended({ capability_tags: [] }), false);
  assert.equal(mcpFindDiscoveryExtended({ protect_supported: true }), true);
  assert.equal(mcpFindDiscoveryExtended({ capability_tags: ["weather"] }), true);

  const parsedFalse = parseFindDiscoveryOptions(new URLSearchParams("q=search&protect_supported=false"));
  assert.equal(parsedFalse.ok, true);
  if (parsedFalse.ok) assert.equal(parsedFalse.options.extended, false);
  const parsedEmpty = parseFindDiscoveryOptions(new URLSearchParams("q=search&capability_tags="));
  assert.equal(parsedEmpty.ok, true);
  if (parsedEmpty.ok) assert.equal(parsedEmpty.options.extended, false);

  const pool = [listing("b.example", 15, 18), listing("a.example", 15, 18)];
  const deps = {
    findAlternatives: async () => ({ fetchedAt: NOW, listings: pool }),
    db: null,
  };
  const plain = await handleFind(new Request("https://vet402.com/api/v1/find?q=search"), deps);
  const noProtect = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=search&protect_supported=false"),
    deps,
  );
  const emptyTags = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=search&capability_tags="),
    deps,
  );
  assert.equal(plain.status, 200);
  const plainBody = await plain.json();
  const noProtectBody = await noProtect.json();
  const emptyTagsBody = await emptyTags.json();
  assert.deepEqual(noProtectBody.alternatives, plainBody.alternatives);
  assert.deepEqual(emptyTagsBody.alternatives, plainBody.alternatives);
  for (const alt of noProtectBody.alternatives as Record<string, unknown>[]) {
    assert.equal("protect_supported" in alt, false);
    assert.equal("capability_tags" in alt, false);
  }

  const mcpPlain = await findSellers(mcpDeps(pool), { query: "search" });
  const mcpFalse = await findSellers(mcpDeps(pool), { query: "search", protect_supported: false });
  const mcpEmpty = await findSellers(mcpDeps(pool), { query: "search", capability_tags: [] });
  assert.notEqual(typeof mcpPlain, "string");
  assert.notEqual(typeof mcpFalse, "string");
  assert.notEqual(typeof mcpEmpty, "string");
  if (typeof mcpPlain === "string" || typeof mcpFalse === "string" || typeof mcpEmpty === "string") return;
  assert.deepEqual(mcpFalse.sellers, mcpPlain.sellers);
  assert.deepEqual(mcpEmpty.sellers, mcpPlain.sellers);
  assert.deepEqual(
    mcpFalse.sellers.map((s) => s.url),
    mcpPlain.sellers.map((s) => s.url),
  );
});

test("p14o medium 3: MCP untested uses the same discovery filters as sellers", async () => {
  flagsBlendOn();
  installRegistry(["protect.example"]);
  const dialect = new PgDialect();
  const { sql: text } = dialect.sqlToQuery(findUntestedSql("%search%"));
  assert.match(text, /x402_endpoint_capability_tags/);
  assert.match(text, /pay_to/);

  const registered = listing("protect.example", 15, 18, ["web-search"]);
  const untestedPlain: FoundListing = foundListingFromRow({
    id: "00000000-0000-4000-8000-00000000000c",
    resource_url: "https://plain.example/v1/search",
    description: "Search the web",
    price_amount: "10000",
    pay_to: "0x2222222222222222222222222222222222222222",
    network: "eip155:8453",
    capability_tags: [],
  });
  const untestedTagged: FoundListing = foundListingFromRow({
    id: "00000000-0000-4000-8000-00000000000d",
    resource_url: "https://protect.example/v1/other",
    description: "Search the web",
    price_amount: "10000",
    pay_to: PAY_TO,
    network: "eip155:8453",
    capability_tags: ["web-search"],
  });

  const protectOnly = await findSellers(mcpDeps([registered], [untestedPlain, untestedTagged]), {
    query: "search",
    protect_supported: true,
  });
  assert.notEqual(typeof protectOnly, "string");
  if (typeof protectOnly === "string") return;
  assert.equal(
    protectOnly.untested.some((row) => row.url === "https://plain.example/v1/search"),
    false,
  );
  assert.equal(
    protectOnly.sellers.every((row) => row.url.includes("protect.example")),
    true,
  );

  const taggedOnly = await findSellers(mcpDeps([registered], [untestedPlain, untestedTagged]), {
    query: "search",
    capability_tags: ["web-search"],
  });
  assert.notEqual(typeof taggedOnly, "string");
  if (typeof taggedOnly === "string") return;
  assert.equal(
    taggedOnly.untested.some((row) => row.url === "https://plain.example/v1/search"),
    false,
  );
  assert.equal(
    taggedOnly.untested.some((row) => row.url === "https://protect.example/v1/other"),
    true,
  );
});

test("p14o low: next_step matches next_action kind and does not keep a pay instruction", () => {
  flagsBothOn();
  const warn = checkSellerNextFields({
    recommendation: "WARN",
    notInCatalog: false,
    url: "https://plain.example/v1/search",
    protectSupported: false,
    legacyNext: verdictNextStep("WARN"),
    amountUsd: 1,
  });
  assert.equal(typeof warn.next_action, "object");
  if (typeof warn.next_action !== "object" || !warn.next_action) return;
  assert.equal(warn.next_action.action_kind, "select_alternative");
  assert.equal(typeof warn.next_step, "string");
  assert.match(String(warn.next_step), /next_action/);
  assert.equal(/Pay only/i.test(String(warn.next_step)), false);

  const allow = checkSellerNextFields({
    recommendation: "ALLOW",
    notInCatalog: false,
    url: "https://plain.example/v1/search",
    protectSupported: false,
    legacyNext: verdictNextStep("ALLOW"),
    amountUsd: 1,
  });
  assert.equal(typeof allow.next_action, "object");
  if (typeof allow.next_action !== "object" || !allow.next_action) return;
  assert.match(String(allow.next_step), /next_action/);
  assert.equal(String(allow.next_step).includes("Pay only if"), false);
});

test("p14o low: six capability tags report one invalid token and the count", () => {
  const six = validateCapabilityTagsInput([
    "web-search",
    "market-data",
    "crypto-price",
    "news-feed",
    "weather",
    "llm-inference",
  ]);
  assert.equal(six.ok, false);
  if (six.ok) return;
  assert.deepEqual(six.unknown, ["invalid"]);
  assert.equal(six.unknown_count, 6);
});
