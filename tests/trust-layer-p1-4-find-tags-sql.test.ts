// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/trust-layer-p1-4-find-tags-sql.test.ts
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import { handleFind } from "@/lib/find/find-handler";
import {
  findListingFromRow,
  readFindAlternatives,
  type FindAlternativesReadContext,
} from "@/lib/find/reads";
import { FIND_MIN_DELIVERED_RATE, FIND_WINDOW_DAYS } from "@/lib/find/rank";
import { findSellers } from "@/lib/mcp/tools";
import type { McpDeps } from "@/lib/mcp/tools";
import { jcsSerialize } from "@/lib/signing/jcs";
import {
  REGISTRY_SNAPSHOT_TYPE,
  resetProtectRegistryCacheForTests,
} from "@/lib/protect/registry-snapshot";

const saved: Record<string, string | undefined> = {};
const FIND_MIN_DELIVERED_PCT = Math.round(FIND_MIN_DELIVERED_RATE * 100);
const PAY_TO = "0x1111111111111111111111111111111111111111";
const dialect = new PgDialect();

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

function installRegistry(origins: string[]) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const body = {
    type: REGISTRY_SNAPSHOT_TYPE,
    asOf: Math.floor(Date.now() / 1000),
    items: origins.map((origin) => ({ origin, deliveryKey: PAY_TO, declarations: [] })),
  };
  const sig = edSign(null, Buffer.from(jcsSerialize(body), "utf8"), privateKey).toString("hex");
  const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  setEnv("PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY", `0x${der.subarray(der.length - 32).toString("hex")}`);
  setEnv("PROTECT_REGISTRY_SNAPSHOT_JSON", JSON.stringify({ ...body, signature: `0x${sig}` }));
  resetProtectRegistryCacheForTests();
}

function sqlRow(withTags: boolean): Record<string, unknown> {
  const row: Record<string, unknown> = {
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
  };
  if (withTags) row.capability_tags = ["weather"];
  return row;
}

function sqlDb(opts: { missingTable?: boolean } = {}) {
  const seen: string[] = [];
  return {
    seen,
    db: {
      execute: async (query: unknown) => {
        const { sql: text } = dialect.sqlToQuery(query as never);
        seen.push(text);
        const wantsTags = text.includes("x402_endpoint_capability_tags");
        if (opts.missingTable && wantsTags) {
          throw Object.assign(new Error('relation "x402_endpoint_capability_tags" does not exist'), {
            code: "42P01",
          });
        }
        return { rows: [sqlRow(wantsTags)] };
      },
    },
  };
}

function findDeps(db: { execute: (query: unknown) => Promise<unknown> }) {
  return {
    findAlternatives: (like: string, limit: number, ctx?: FindAlternativesReadContext) =>
      readFindAlternatives(db as never, like, {
        limit,
        minDeliveredPct: FIND_MIN_DELIVERED_PCT,
        windowDays: FIND_WINDOW_DAYS,
        ...ctx,
      }),
    db: null,
  };
}

function mcpSqlDeps(db: { execute: (query: unknown) => Promise<unknown> }): McpDeps {
  return {
    findAlternatives: (like: string, limit: number, ctx?: FindAlternativesReadContext) =>
      readFindAlternatives(db as never, like, {
        limit,
        minDeliveredPct: FIND_MIN_DELIVERED_PCT,
        windowDays: FIND_WINDOW_DAYS,
        ...ctx,
      }),
    findUntested: async () => [],
  } as unknown as McpDeps;
}

test("blend on plain find reads registered tags through SQL (D04)", async () => {
  flagsBlendOn();
  const { db, seen } = sqlDb();
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=weather"), findDeps(db));
  assert.equal(res.status, 200);
  const body = await res.json();
  const alt = (body.alternatives as { capability_tags: unknown }[])[0];
  assert.equal(seen.some((text) => text.includes("x402_endpoint_capability_tags")), true);
  assert.deepEqual(alt?.capability_tags, ["weather"]);

  const mcpSeen = sqlDb();
  const mcp = await findSellers(mcpSqlDeps(mcpSeen.db), { query: "weather" });
  assert.notEqual(typeof mcp, "string");
  if (typeof mcp === "string") return;
  assert.equal(mcpSeen.seen.some((text) => text.includes("x402_endpoint_capability_tags")), true);
  assert.deepEqual(mcp.sellers[0]?.capability_tags, ["weather"]);
});

test("blend on protect_supported-only find reads registered tags through SQL (D05)", async () => {
  flagsBlendOn();
  installRegistry(["weather.example"]);
  const { db, seen } = sqlDb();
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=weather&protect_supported=true"),
    findDeps(db),
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  const alt = (body.alternatives as { capability_tags: unknown }[])[0];
  assert.equal(seen.some((text) => text.includes("x402_endpoint_capability_tags")), true);
  assert.deepEqual(alt?.capability_tags, ["weather"]);

  const mcpSeen = sqlDb();
  const mcp = await findSellers(mcpSqlDeps(mcpSeen.db), { query: "weather", protect_supported: true });
  assert.notEqual(typeof mcp, "string");
  if (typeof mcp === "string") return;
  assert.equal(mcpSeen.seen.some((text) => text.includes("x402_endpoint_capability_tags")), true);
  assert.deepEqual(mcp.sellers[0]?.capability_tags, ["weather"]);
});

test("blend on capability_tags filter reads registered tags through SQL (D07)", async () => {
  flagsBlendOn();
  const { db, seen } = sqlDb();
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=weather&capability_tags=weather"),
    findDeps(db),
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  const alt = (body.alternatives as { capability_tags: unknown }[])[0];
  assert.equal(seen.some((text) => text.includes("x402_endpoint_capability_tags")), true);
  assert.deepEqual(alt?.capability_tags, ["weather"]);

  const mcpSeen = sqlDb();
  const mcp = await findSellers(mcpSqlDeps(mcpSeen.db), { query: "weather", capability_tags: ["weather"] });
  assert.notEqual(typeof mcp, "string");
  if (typeof mcp === "string") return;
  assert.equal(mcpSeen.seen.some((text) => text.includes("x402_endpoint_capability_tags")), true);
  assert.deepEqual(mcp.sellers[0]?.capability_tags, ["weather"]);
});

test("blend on plain find with missing tag table returns null tags and a reason, not [] (D04 G2)", async () => {
  flagsBlendOn();
  const { db } = sqlDb({ missingTable: true });
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=weather"), findDeps(db));
  assert.equal(res.status, 200);
  const body = await res.json();
  const alt = (body.alternatives as { capability_tags: unknown; capability_tags_reason?: unknown }[])[0];
  assert.equal(alt?.capability_tags, null);
  assert.equal(alt?.capability_tags_reason, "capability_tags_unavailable");
  assert.notDeepEqual(alt?.capability_tags, []);
});

test("blend on protect_supported-only with missing tag table stays 200 with null tags (D05 G2)", async () => {
  flagsBlendOn();
  installRegistry(["weather.example"]);
  const { db } = sqlDb({ missingTable: true });
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=weather&protect_supported=true"),
    findDeps(db),
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  const alt = (body.alternatives as { capability_tags: unknown; capability_tags_reason?: unknown }[])[0];
  assert.equal(alt?.capability_tags, null);
  assert.equal(alt?.capability_tags_reason, "capability_tags_unavailable");
});

test("findListingFromRow keeps SQL tags and maps a missing column to null", () => {
  assert.deepEqual(findListingFromRow(sqlRow(true)).capabilityTags, ["weather"]);
  assert.equal(findListingFromRow(sqlRow(false)).capabilityTags, null);
});
