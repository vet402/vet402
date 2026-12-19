// TEST_DATABASE_URL=postgres:///vouch_wt_p14_1219 env -u DATABASE_URL \
//   ./node_modules/.bin/tsx --test --test-force-exit --test-concurrency=1 tests/trust-layer-p1-4-find.pg.test.ts
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { jcsSerialize } from "@/lib/signing/jcs";
import { REGISTRY_SNAPSHOT_TYPE, resetProtectRegistryCacheForTests } from "@/lib/protect/registry-snapshot";

const savedEnv: Record<string, string | undefined> = {};

function setEnv(key: string, value: string | undefined) {
  if (!(key in savedEnv)) savedEnv[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(savedEnv)) delete savedEnv[k];
  resetProtectRegistryCacheForTests();
});

/** Signed registry snapshot so isListingProtectSupported sees origin + pay_to as registered. */
function installSignedRegistry(items: { origin: string; deliveryKey: string }[]) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const body = {
    type: REGISTRY_SNAPSHOT_TYPE,
    asOf: Math.floor(Date.now() / 1000),
    items: items.map((it) => ({ ...it, declarations: [] })),
  };
  const sig = edSign(null, Buffer.from(jcsSerialize(body), "utf8"), privateKey).toString("hex");
  const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  setEnv("PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY", `0x${der.subarray(der.length - 32).toString("hex")}`);
  setEnv("PROTECT_REGISTRY_SNAPSHOT_JSON", JSON.stringify({ ...body, signature: `0x${sig}` }));
  setEnv("PROTECT_REGISTRY_SNAPSHOT_URL", undefined);
  resetProtectRegistryCacheForTests();
}

async function payToOf(db: { execute: (q: unknown) => Promise<unknown> }, endpointId: string): Promise<string> {
  const { sql } = await import("drizzle-orm");
  const raw = await db.execute(sql`SELECT pay_to FROM x402_endpoints WHERE id = ${endpointId}::uuid`);
  const rows = (Array.isArray(raw) ? raw : ((raw as { rows?: { pay_to: string }[] }).rows ?? [])) as {
    pay_to: string;
  }[];
  return rows[0]!.pay_to;
}

const TEST_DB = process.env.TEST_DATABASE_URL;
if (!TEST_DB) {
  test("trust-layer P1-4 find protect_supported (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("find_x402_sellers protect_supported=true filters to registered origin", async () => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { canonicalUrl, resourceId, endpointHash } = await import("@/lib/ids/canonical");
    const { readFindAlternatives } = await import("@/lib/find/reads");
    const { readFindUntested } = await import("@/lib/mcp/reads");
    const { findSellers } = await import("@/lib/mcp/tools");
    const { searchLikePattern } = await import("@/lib/observatory/reader");
    const { FIND_POOL_SIZE, FIND_WINDOW_DAYS, FIND_MIN_DELIVERED_RATE } = await import("@/lib/find/rank");

    const db = getDb()!;
    await db.execute(
      sql`TRUNCATE protect_outcome_payers_internal, protect_outcomes, x402_endpoints, x402_l1_purchases RESTART IDENTITY CASCADE`,
    );

    async function insertEp(url: string): Promise<string> {
      const c = canonicalUrl(url)!;
      const rid = resourceId("GET", c.url);
      const eh = endpointHash(c.url);
      const u = new URL(c.url);
      const resourceKey = `${u.host}${u.pathname}`.toLowerCase();
      const raw = await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, description, status, canonical_url, resource_id, endpoint_hash, last_seen_at)
        VALUES (${resourceKey}, ${url}, 'cdp_bazaar', 'GET', 'eip155:8453', ${"0x" + resourceKey.length.toString(16).padStart(40, "0")},
          '10000', ${"Search " + resourceKey}, 'active', ${c.url}, ${rid}, ${eh}, now())
        RETURNING id::text AS id`);
      const rows = (Array.isArray(raw) ? raw : ((raw as unknown as { rows?: { id: string }[] }).rows ?? [])) as {
        id: string;
      }[];
      return rows[0]!.id;
    }

    async function buy(endpointId: string, pad: string) {
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, attempted_at, status, network, http_status_paid, payload_non_empty, tx_hash, spent_units, amount_units)
        VALUES (${endpointId}::uuid, now(), 'settled', 'eip155:8453', 200, true, '0x' || lpad(${pad}, 64, 'a'), '1000', '1000')`);
    }

    const prot = await insertEp("https://protect.example/v1/search");
    const plain = await insertEp("https://plain.example/v1/search");
    await buy(prot, "p");
    await buy(plain, "q");
    installSignedRegistry([{ origin: "protect.example", deliveryKey: await payToOf(db as never, prot) }]);

    await db.execute(sql`
      INSERT INTO protect_outcomes (
        type, idempotency_key, payment_info_hash, item_index, batch_id, lane, chain, token, receiver, origin,
        amount, verdict, reason_codes, capture_tx_hash, void_tx_hash, decided_at, affiliated, key_id, signature, body_jcs
      ) VALUES (
        'protect_outcome.v1',
        '0x' || lpad('1', 64, 'b'),
        '0x' || lpad('2', 64, 'c'),
        null, null, 'lite', 'eip155:8453',
        '0x' || lpad('3', 40, 'd'),
        '0x' || lpad('4', 40, 'e'),
        'protect.example',
        '1000000', 'pass', '[]'::jsonb,
        '0x' || lpad('5', 64, 'f'), null,
        now(), false, 'kid1', '0xab', '{}'
      )`);

    const opts = {
      limit: FIND_POOL_SIZE,
      minDeliveredPct: Math.round(FIND_MIN_DELIVERED_RATE * 100),
      windowDays: FIND_WINDOW_DAYS,
    };
    const query = "search";
    const like = searchLikePattern(query)!;
    const deps = {
      resolve: (async () => ({ result: { resource: null }, endpoints: [] })) as never,
      decide: (async () => null) as never,
      l1Purchases: async () => [],
      sellerPage: {} as never,
      hostExtras: async () => ({ fetchedAt: new Date().toISOString(), listings: [], purchases: [] }),
      findAlternatives: (l: string, limit: number) => readFindAlternatives(db, l, { ...opts, limit }),
      findUntested: (l: string) => readFindUntested(db, l),
    } as import("@/lib/mcp/tools").McpDeps;

    const all = await findSellers(deps, { query, limit: 10 });
    assert.notEqual(typeof all, "string");
    if (typeof all === "string") return;
    assert.equal(all.sellers.length, 2);

    // protect_supported is a blend-on filter (D05). Structured next_action needs both funnel flags.
    setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
    setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
    setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
    const filtered = await findSellers(deps, { query, limit: 10, protect_supported: true });
    assert.notEqual(typeof filtered, "string");
    if (typeof filtered === "string") return;
    assert.equal(filtered.sellers.length, 1);
    assert.match(filtered.sellers[0]!.url, /protect\.example/);
    assert.equal(filtered.sellers[0]!.protect_supported, true);
    assert.ok(filtered.next_action?.action_kind);
  });

  test("handleFind protect_supported=true matches findSellers filter", async () => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { canonicalUrl, resourceId, endpointHash } = await import("@/lib/ids/canonical");
    const { readFindAlternatives } = await import("@/lib/find/reads");
    const { readFindUntested } = await import("@/lib/mcp/reads");
    const { findSellers } = await import("@/lib/mcp/tools");
    const { handleFind } = await import("@/lib/find/find-handler");
    const { FIND_POOL_SIZE, FIND_WINDOW_DAYS, FIND_MIN_DELIVERED_RATE } = await import("@/lib/find/rank");

    const db = getDb()!;
    await db.execute(
      sql`TRUNCATE protect_outcome_payers_internal, protect_outcomes, x402_endpoints, x402_l1_purchases RESTART IDENTITY CASCADE`,
    );

    async function insertEp(url: string): Promise<string> {
      const c = canonicalUrl(url)!;
      const rid = resourceId("GET", c.url);
      const eh = endpointHash(c.url);
      const u = new URL(c.url);
      const resourceKey = `${u.host}${u.pathname}`.toLowerCase();
      const raw = await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, description, status, canonical_url, resource_id, endpoint_hash, last_seen_at)
        VALUES (${resourceKey}, ${url}, 'cdp_bazaar', 'GET', 'eip155:8453', ${"0x" + resourceKey.length.toString(16).padStart(40, "0")},
          '10000', ${"Search " + resourceKey}, 'active', ${c.url}, ${rid}, ${eh}, now())
        RETURNING id::text AS id`);
      const rows = (Array.isArray(raw) ? raw : ((raw as unknown as { rows?: { id: string }[] }).rows ?? [])) as {
        id: string;
      }[];
      return rows[0]!.id;
    }

    async function buy(endpointId: string, pad: string) {
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, attempted_at, status, network, http_status_paid, payload_non_empty, tx_hash, spent_units, amount_units)
        VALUES (${endpointId}::uuid, now(), 'settled', 'eip155:8453', 200, true, '0x' || lpad(${pad}, 64, 'a'), '1000', '1000')`);
    }

    const prot = await insertEp("https://protect.example/v1/search");
    const plain = await insertEp("https://plain.example/v1/search");
    await buy(prot, "p");
    await buy(plain, "q");
    installSignedRegistry([{ origin: "protect.example", deliveryKey: await payToOf(db as never, prot) }]);

    await db.execute(sql`
      INSERT INTO protect_outcomes (
        type, idempotency_key, payment_info_hash, item_index, batch_id, lane, chain, token, receiver, origin,
        amount, verdict, reason_codes, capture_tx_hash, void_tx_hash, decided_at, affiliated, key_id, signature, body_jcs
      ) VALUES (
        'protect_outcome.v1',
        '0x' || lpad('1', 64, 'b'),
        '0x' || lpad('2', 64, 'c'),
        null, null, 'lite', 'eip155:8453',
        '0x' || lpad('3', 40, 'd'),
        '0x' || lpad('4', 40, 'e'),
        'protect.example',
        '1000000', 'pass', '[]'::jsonb,
        '0x' || lpad('5', 64, 'f'), null,
        now(), false, 'kid1', '0xab', '{}'
      )`);

    const opts = {
      limit: FIND_POOL_SIZE,
      minDeliveredPct: Math.round(FIND_MIN_DELIVERED_RATE * 100),
      windowDays: FIND_WINDOW_DAYS,
    };
    const query = "search";
    const deps = {
      findAlternatives: (l: string, limit: number) => readFindAlternatives(db, l, { ...opts, limit }),
      findUntested: (l: string) => readFindUntested(db, l),
      db,
    };

    setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
    const mcpFiltered = await findSellers(deps as never, { query, limit: 10, protect_supported: true });
    assert.notEqual(typeof mcpFiltered, "string");
    if (typeof mcpFiltered === "string") return;

    const http = await handleFind(
      new Request(`https://vet402.com/api/v1/find?q=${encodeURIComponent(query)}&protect_supported=true`),
      { findAlternatives: deps.findAlternatives, db },
    );
    assert.equal(http.status, 200);
    const body = await http.json();
    assert.equal(body.alternatives.length, 1);
    assert.match(body.alternatives[0]!.url, /protect\.example/);
    assert.equal(body.alternatives[0]!.protect_supported, true);
    assert.equal(body.alternatives[0]!.url, mcpFiltered.sellers[0]!.url);
  });
}