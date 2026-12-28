// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/trust-layer-p1-4-find-flag-gate.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import { agentCardForSettled } from "@/lib/a2a/agent-card";
import { FIND_DISCOVERY_FILTER_REASON_CODE } from "@/lib/find/find-discovery-query";
import { handleFind } from "@/lib/find/find-handler";
import type { FindListing } from "@/lib/find/reads";
import {
  CapabilityTagsTableMissingError,
  findAlternativesSql,
  isMissingCapabilityTagsTable,
  readFindAlternatives,
  type FindAlternativesReadContext,
} from "@/lib/find/reads";
import { findSellers } from "@/lib/mcp/tools";
import { clearP14TrustFlags } from "./helpers/find-origin-main-legacy";

const fetchedAt = "2026-12-18T12:00:00.000Z";
let obsSeq = 0;

function listing(host: string, delivered: number, attempts: number): FindListing {
  obsSeq += 1;
  return {
    resourceKey: `${host}/v1/search`.toLowerCase(),
    url: `https://${host}/v1/search`,
    description: "Search the web",
    observatoryId: `00000000-0000-4000-8000-${String(obsSeq).padStart(12, "0")}`,
    network: "eip155:8453",
    priceAsset: null, priceAmount: "10000",
    delivered30d: delivered,
    paidAttempts30d: attempts,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-01T00:00:00.000Z",
  };
}

test("flags off: protect_supported=true is rejected on REST and MCP", async () => {
  const restore = clearP14TrustFlags();
  try {
    const pool = [listing("b.example", 15, 18), listing("a.example", 9, 10)];
    const query = "search";
    const deps = {
      findAlternatives: async () => ({ fetchedAt, listings: pool }),
      db: null,
    };
    const filtered = await handleFind(
      new Request(`https://vet402.com/api/v1/find?q=${query}&protect_supported=true`),
      deps,
    );
    assert.equal(filtered.status, 400);
    const body = await filtered.json();
    assert.equal(body.reason_code, FIND_DISCOVERY_FILTER_REASON_CODE);

    const mcpFiltered = await findSellers(
      { findAlternatives: async () => ({ fetchedAt, listings: pool }), findUntested: async () => [] } as never,
      { query, protect_supported: true },
    );
    assert.equal(mcpFiltered, FIND_DISCOVERY_FILTER_REASON_CODE);
  } finally {
    restore();
  }
});

test("flags off: readFindAlternatives SQL omits capability tag table", () => {
  const restore = clearP14TrustFlags();
  try {
    const dialect = new PgDialect();
    const { sql: text } = dialect.sqlToQuery(
      findAlternativesSql("%search%", { limit: 5, minDeliveredPct: 80, windowDays: 30 }, false),
    );
    assert.doesNotMatch(text, /x402_endpoint_capability_tags/);
  } finally {
    restore();
  }
});

test("flags off: readFindAlternatives does not query the tag table", async () => {
  const restore = clearP14TrustFlags();
  try {
    let sawTagTable = false;
    const db = {
      execute: async (query: unknown) => {
        const dialect = new PgDialect();
        const { sql: text } = dialect.sqlToQuery(query as never);
        if (text.includes("x402_endpoint_capability_tags")) sawTagTable = true;
        return { rows: [] };
      },
    };
    await readFindAlternatives(db as never, "%search%", { limit: 5, minDeliveredPct: 80, windowDays: 30 });
    assert.equal(sawTagTable, false);
  } finally {
    restore();
  }
});

test("isMissingCapabilityTagsTable: only x402_endpoint_capability_tags 42P01", () => {
  const tagTable = Object.assign(new Error('relation "x402_endpoint_capability_tags" does not exist'), {
    code: "42P01",
  });
  const otherTable = Object.assign(new Error('relation "x402_endpoints" does not exist'), { code: "42P01" });
  assert.equal(isMissingCapabilityTagsTable(tagTable), true);
  assert.equal(isMissingCapabilityTagsTable(otherTable), false);
});

test("blend on: protect_supported alone does not require tag table (D05)", async () => {
  const prev = process.env.PROTECT_RANKING_BLEND_ENABLED;
  process.env.PROTECT_RANKING_BLEND_ENABLED = "true";
  const err = Object.assign(new Error('relation "x402_endpoint_capability_tags" does not exist'), { code: "42P01" });
  const failDb = { execute: async () => Promise.reject(err) };
  const pool = [listing("search.example", 15, 18)];
  try {
    const http = await handleFind(new Request("https://vet402.com/api/v1/find?q=search&protect_supported=true"), {
      findAlternatives: (_like: string, _limit: number, ctx?: FindAlternativesReadContext) => {
        assert.equal(ctx?.requireCapabilityTagsTable, false);
        return Promise.resolve({ fetchedAt, listings: pool });
      },
      db: null,
      protectRegistrationForRequest: async () => ({ registry: { ok: true, active: new Map() } }),
    });
    assert.equal(http.status, 200);
    await assert.rejects(
      () =>
        readFindAlternatives(failDb as never, "%search%", {
          limit: 5,
          minDeliveredPct: 80,
          windowDays: 30,
          requireCapabilityTagsTable: true,
        }),
      CapabilityTagsTableMissingError,
    );
  } finally {
    if (prev === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
    else process.env.PROTECT_RANKING_BLEND_ENABLED = prev;
  }
});

test("blend on: unrelated 42P01 is not treated as missing tag table", async () => {
  const prev = process.env.PROTECT_RANKING_BLEND_ENABLED;
  process.env.PROTECT_RANKING_BLEND_ENABLED = "true";
  const err = Object.assign(new Error('relation "x402_endpoints" does not exist'), { code: "42P01" });
  const failDb = { execute: async () => Promise.reject(err) };
  try {
    await assert.rejects(
      () =>
        readFindAlternatives(failDb as never, "%search%", {
          limit: 5,
          minDeliveredPct: 80,
          windowDays: 30,
          requireCapabilityTagsTable: true,
        }),
      (e: unknown) => {
        assert.notEqual(e instanceof CapabilityTagsTableMissingError, true);
        return true;
      },
    );
  } finally {
    if (prev === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
    else process.env.PROTECT_RANKING_BLEND_ENABLED = prev;
  }
});

test("blend on: capability_tags filter with missing tag table returns reasoned 503 on REST and MCP", async () => {
  const prev = process.env.PROTECT_RANKING_BLEND_ENABLED;
  process.env.PROTECT_RANKING_BLEND_ENABLED = "true";
  const err = Object.assign(new Error('relation "x402_endpoint_capability_tags" does not exist'), { code: "42P01" });
  const failDb = { execute: async () => Promise.reject(err) };
  try {
    const http = await handleFind(new Request("https://vet402.com/api/v1/find?q=search&capability_tags=weather"), {
      findAlternatives: (like: string, limit: number, ctx?: FindAlternativesReadContext) =>
        readFindAlternatives(failDb as never, like, {
          limit,
          minDeliveredPct: 80,
          windowDays: 30,
          ...ctx,
        }),
      db: null,
    });
    assert.equal(http.status, 503);
    const body = await http.json();
    assert.equal(body.error, "temporarily_unavailable");
    assert.equal(body.reason, "capability_tags_unavailable");

    await assert.rejects(
      () =>
        findSellers(
          {
            findAlternatives: (like: string, limit: number, ctx?: FindAlternativesReadContext) =>
              readFindAlternatives(failDb as never, like, {
                limit,
                minDeliveredPct: 80,
                windowDays: 30,
                ...ctx,
              }),
            findUntested: async () => [],
          } as never,
          { query: "search", capability_tags: ["weather"] },
        ),
      CapabilityTagsTableMissingError,
    );
  } finally {
    if (prev === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
    else process.env.PROTECT_RANKING_BLEND_ENABLED = prev;
  }
});

test("agent card: protect_pay routing only when both funnel flags are on", () => {
  const prev = {
    funnel: process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED,
    protect: process.env.SAFE_PAY_PLAN_PROTECT_ENABLED,
  };
  delete process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED;
  delete process.env.SAFE_PAY_PLAN_PROTECT_ENABLED;
  const off = agentCardForSettled(17_000).skills.find((s) => s.id === "safe_pay_plan");
  assert.ok(off);
  assert.doesNotMatch(off!.description, /protect_pay/);
  assert.equal(off!.name, "Plan an x402 payment");

  process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = "true";
  process.env.SAFE_PAY_PLAN_PROTECT_ENABLED = "true";
  const on = agentCardForSettled(17_000).skills.find((s) => s.id === "safe_pay_plan");
  assert.ok(on);
  assert.match(on!.description, /protect_pay/);
  assert.equal(on!.name, "Safe Pay Plan with Protect Escrow");

  if (prev.funnel === undefined) delete process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED;
  else process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = prev.funnel;
  if (prev.protect === undefined) delete process.env.SAFE_PAY_PLAN_PROTECT_ENABLED;
  else process.env.SAFE_PAY_PLAN_PROTECT_ENABLED = prev.protect;
});