// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/trust-layer-p1-4-find-pool.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { handleFind } from "@/lib/find/find-handler";
import { FIND_DISCOVERY_FILTER_POOL_SIZE } from "@/lib/find/pool";
import { FIND_POOL_SIZE } from "@/lib/find/rank";
import type { FindListing } from "@/lib/find/reads";
import { findSellers } from "@/lib/mcp/tools";
import { PROTECT_P14_DECISION_TABLE, PROTECT_P14_SPEC_GAPS } from "./fixtures/protect-p1-4-decision-table";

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

test("D04 blend on plain REST find widens the SQL pool to 100", async () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  const limits: number[] = [];
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=search"), {
    findAlternatives: async (_like, limit) => {
      limits.push(limit);
      return { fetchedAt: new Date().toISOString(), listings: [listing] };
    },
    db: null,
  });
  assert.equal(res.status, 200);
  assert.ok(limits.length > 0);
  assert.equal(limits.every((n) => n === FIND_DISCOVERY_FILTER_POOL_SIZE), true);
  assert.equal(FIND_DISCOVERY_FILTER_POOL_SIZE, 100);
  const row = PROTECT_P14_DECISION_TABLE.find((x) => x.id === "D04");
  assert.match(row!.find_ranking, /100/);
});

test("D04 blend on plain MCP find widens the SQL pool to 100", async () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  const limits: number[] = [];
  const out = await findSellers(
    {
      findAlternatives: async (_like: string, limit: number) => {
        limits.push(limit);
        return { fetchedAt: new Date().toISOString(), listings: [listing] };
      },
      findUntested: async () => [],
    } as never,
    { query: "search", limit: 3 },
  );
  assert.notEqual(typeof out, "string");
  assert.ok(limits.length > 0);
  assert.equal(limits.every((n) => n === FIND_DISCOVERY_FILTER_POOL_SIZE), true);
});

test("blend off plain find keeps the legacy pool size", async () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "false");
  const limits: number[] = [];
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=search"), {
    findAlternatives: async (_like, limit) => {
      limits.push(limit);
      return { fetchedAt: new Date().toISOString(), listings: [listing] };
    },
    db: null,
  });
  assert.equal(res.status, 200);
  assert.ok(limits.length > 0);
  assert.equal(limits.every((n) => n === FIND_POOL_SIZE), true);
});

test("G6 records that sellers outside the SQL LIMIT stay unreachable", () => {
  const gap = PROTECT_P14_SPEC_GAPS.find((x) => x.id === "G6");
  assert.ok(gap);
  assert.match(gap!.chosen, /100/);
  assert.match(gap!.reason, /SQL/);
});
