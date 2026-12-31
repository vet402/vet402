// Run: TEST_DATABASE_URL=postgres://localhost/cur_l2 npx tsx --test --test-concurrency=2 --test-force-exit tests/last-delivered-l2-schema.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { buildDiscoveryResourcesColumnEntries } from "@/lib/discovery-api/resources";
import { finishDiscoverySearchFromFindBody } from "@/lib/discovery-api/search";
import { readLastDeliveredL2SchemaForEndpoints } from "@/lib/delivery/last-delivered-l2-schema";
import type { DeliveryFeedRow } from "@/lib/delivery/sellers-feed";

const TEST_DB = process.env.TEST_DATABASE_URL;
const BASE = "eip155:8453";

if (!TEST_DB) {
  test("last-delivered-l2-schema (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  async function seedEndpoint(key: string) {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_l1_purchases, x402_endpoints CASCADE`);
    const [e] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: key,
        resourceUrl: `https://${key}`,
        method: "GET",
        source: "cdp_bazaar",
        resourceId: createHash("sha256").update(`GET https://${key}`).digest("hex"),
        network: BASE,
        payTo: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        priceAmount: "1000",
        status: "active",
        lastSeenAt: new Date(),
      })
      .returning();
    return { db, schema, id: e.id as string };
  }

  async function deliveredBuy(
    db: Awaited<ReturnType<typeof import("@/lib/db/client").getDb>>,
    schema: typeof import("@/lib/db/schema"),
    endpointId: string,
    when: Date,
    l2Schema: string,
    over: Partial<typeof schema.x402L1Purchases.$inferInsert> = {},
  ) {
    await db!.insert(schema.x402L1Purchases).values({
      id: randomUUID(),
      endpointId,
      status: "settled",
      network: BASE,
      attemptedAt: when,
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      l2Schema,
      ...over,
    });
  }

  test("readLastDeliveredL2SchemaForEndpoints follows last_delivered_at, not the newest delivered row", async () => {
    const { db, schema, id } = await seedEndpoint("l2-align.example/x");
    await deliveredBuy(db, schema, id, new Date("2026-12-01T00:00:00.000Z"), "mismatch");
    await deliveredBuy(db, schema, id, new Date("2026-12-20T00:00:00.000Z"), "match");
    const older = "2026-12-01T00:00:00.000Z";
    const map = await readLastDeliveredL2SchemaForEndpoints(db, [{ endpointId: id, lastDeliveredAt: older }]);
    assert.equal(map.get(id), "mismatch");
    const newerOnly = await readLastDeliveredL2SchemaForEndpoints(db, [{ endpointId: id, lastDeliveredAt: "2026-12-20T00:00:00.000Z" }]);
    assert.equal(newerOnly.get(id), "match");
  });

  test("millisecond ISO from find matches purchase rows with sub-millisecond attempted_at", async () => {
    const { db, schema, id } = await seedEndpoint("l2-ms.example/x");
    await deliveredBuy(db, schema, id, new Date("2026-12-10T00:00:00.123456Z"), "no_declaration");
    const isoMs = "2026-12-10T00:00:00.123Z";
    const map = await readLastDeliveredL2SchemaForEndpoints(db, [{ endpointId: id, lastDeliveredAt: isoMs }]);
    assert.equal(map.get(id), "no_declaration");
  });

  test("discovery search and resources expose l2 on the same purchase as last_delivered_at", async () => {
    const { db, schema, id } = await seedEndpoint("l2-disc.example/x");
    const older = "2026-12-01T00:00:00.000Z";
    await deliveredBuy(db, schema, id, new Date(older), "mismatch");
    await deliveredBuy(db, schema, id, new Date("2026-12-20T00:00:00.000Z"), "match");

    const disc = await finishDiscoverySearchFromFindBody(
      {
        query: "x",
        query_used: null,
        limit: 10,
        limit_clamped: false,
        query_trimmed: false,
        filters: { type: null, network: null, payTo: null, scheme: null, extensions: null },
        ignored: [],
        deps: { findAlternatives: async () => ({ fetchedAt: older, listings: [] }), checkRows: async () => new Map(), db: null },
        db,
        readCatalog: async () =>
          new Map([
            [
              id,
              {
                resourceUrl: "https://l2-disc.example/x",
                method: "GET",
                description: "x",
                rawAccepts: [
                  {
                    scheme: "exact",
                    network: BASE,
                    amount: "1000",
                    asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
                    payTo: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    maxTimeoutSeconds: 60,
                  },
                ],
                declaredSchema: null,
                declaredInput: null,
                lastUpdated: older,
              },
            ],
          ]),
      },
      {
        alternatives: [
          {
            record_url: `https://vet402.com/observatory/e/${id}`,
            check: { recommendation: "ALLOW" },
            delivered_30d: 9,
            paid_attempts_30d: 10,
            last_delivered_at: older,
          },
        ],
      },
    );
    assert.equal(disc.ok, true);
    if (!disc.ok) return;
    const vet = disc.body.resources[0]!.extensions!.vet402 as { last_delivered_at: string; last_delivered_l2_schema: string };
    assert.equal(vet.last_delivered_at, older);
    assert.equal(vet.last_delivered_l2_schema, "mismatch");

    const feedRow: DeliveryFeedRow = {
      endpoint_id: id,
      url: "https://l2-disc.example/x",
      method: "GET",
      listing_network: BASE,
      network: BASE,
      price_usd: 0.01,
      listed_in: "bazaar",
      bazaar_payers_30d: 1,
      delivered_30d: 9,
      paid_attempts_30d: 10,
      settled_not_delivered_30d: 0,
      last_attempt_at_30d: older,
      last_delivered_at_30d: older,
      last_delivered_network_30d: BASE,
      last_delivered_pay_to_30d: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      last_delivered_tx_30d: "0xabc",
      record_url: `https://vet402.com/observatory/e/${id}`,
      window_purchase_networks: [BASE],
      host: "l2-disc.example",
      policy_allows: [],
    };
    const column = await buildDiscoveryResourcesColumnEntries(
      {
        db,
        loadSnapshot: async () => ({ as_of: older, rows: [feedRow] }),
        readFindStats: async () => new Map([[id, { paidAttempts30d: 10, delivered30d: 9, resultUnseen30d: 0 }]]),
        readCatalog: async () =>
          new Map([
            [
              id,
              {
                resourceUrl: feedRow.url,
                method: "GET",
                description: "x",
                rawAccepts: feedRow.window_purchase_networks.map(() => ({
                  scheme: "exact",
                  network: BASE,
                  amount: "1000",
                  asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
                  payTo: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  maxTimeoutSeconds: 60,
                })),
                declaredSchema: null,
                declaredInput: null,
                lastUpdated: older,
              },
            ],
          ]),
      },
      { as_of: older, rows: [feedRow] },
    );
    assert.equal(column.entries.length, 1);
    assert.equal(column.entries[0]!.vet402.last_delivered_at, older);
    assert.equal(column.entries[0]!.vet402.last_delivered_l2_schema, "mismatch");
  });

  test("blind purchase at last_delivered_at yields null l2 in search", async () => {
    const { db, schema, id } = await seedEndpoint("l2-blind.example/x");
    const at = "2026-12-01T00:00:00.000Z";
    await deliveredBuy(db, schema, id, new Date(at), "match", {
      blindUntil: new Date("2030-01-01T00:00:00.000Z"),
    });
    const disc = await finishDiscoverySearchFromFindBody(
      {
        query: "x",
        query_used: null,
        limit: 10,
        limit_clamped: false,
        query_trimmed: false,
        filters: { type: null, network: null, payTo: null, scheme: null, extensions: null },
        ignored: [],
        deps: { findAlternatives: async () => ({ fetchedAt: at, listings: [] }), checkRows: async () => new Map(), db: null },
        db,
        readCatalog: async () =>
          new Map([
            [
              id,
              {
                resourceUrl: "https://l2-blind.example/x",
                method: "GET",
                description: "x",
                rawAccepts: [
                  {
                    scheme: "exact",
                    network: BASE,
                    amount: "1000",
                    asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
                    payTo: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    maxTimeoutSeconds: 60,
                  },
                ],
                declaredSchema: null,
                declaredInput: null,
                lastUpdated: at,
              },
            ],
          ]),
      },
      {
        alternatives: [
          {
            record_url: `https://vet402.com/observatory/e/${id}`,
            check: { recommendation: "ALLOW" },
            last_delivered_at: at,
          },
        ],
      },
    );
    assert.equal(disc.ok, true);
    if (!disc.ok) return;
    const vet = disc.body.resources[0]!.extensions!.vet402 as { last_delivered_l2_schema: string | null };
    assert.equal(vet.last_delivered_l2_schema, null);
  });
}