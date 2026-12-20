import { test } from "node:test";
import assert from "node:assert/strict";
import { sql, type SQL } from "drizzle-orm";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import {
  x402EndpointCapabilityTags,
  x402Endpoints,
  x402L1Purchases,
} from "@/lib/db/schema";
import { resetResponseSigningCacheForTests } from "@/lib/signing/response-signature";
import { loadBucketAggregate } from "@/lib/price-reference/query";

function installTestKey() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const der = privateKey.export({ format: "der", type: "pkcs8" });
  process.env.VET402_RESPONSE_SIGNING_KEY = der.toString("base64");
  resetResponseSigningCacheForTests();
}

async function deleteOwnRows(
  db: { execute: (query: SQL) => Promise<unknown> },
  host: string,
) {
  const prefix = `https://${host}%`;
  await db.execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id IN (SELECT id FROM x402_endpoints WHERE resource_url LIKE ${prefix})`);
  await db.execute(sql`DELETE FROM x402_endpoint_capability_tags WHERE endpoint_id IN (SELECT id FROM x402_endpoints WHERE resource_url LIKE ${prefix})`);
  await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_url LIKE ${prefix}`);
}

test("loadBucketAggregate reads curated tags and L1 purchases", async (t) => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    t.skip("TEST_DATABASE_URL is not set");
    return;
  }
  installTestKey();
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const postgres = (await import("postgres")).default;
  const schema = await import("@/lib/db/schema");
  const client = postgres(url, { max: 1, idle_timeout: 2, connect_timeout: 5 });
  const db = drizzle(client, { schema });
  const now = new Date("2026-12-19T00:00:00.000Z");
  const host = `wt-p22-price-${Date.now()}.example`;
  const resourceUrl = `https://${host}/v1/pdf/parse`;
  try {
    const before = await loadBucketAggregate(db, { use_bucket: "doc-parse", network: null }, now);
    const beforeListings = before?.listings_n ?? 0;

    await deleteOwnRows(db, host);

    const [ep] = await db
      .insert(x402Endpoints)
      .values({
        resourceKey: resourceUrl,
        resourceUrl,
        source: "cdp_bazaar",
        status: "active",
        description: "pdf document parse",
        network: "eip155:8453",
        priceAmount: "1000000",
        priceAsset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      })
      .returning({ id: x402Endpoints.id });

    await db.insert(x402EndpointCapabilityTags).values({ endpointId: ep!.id, useBucket: "doc-parse" });

    const endpoints = Array.from({ length: 3 }, (_, i) => `https://${host}/extra-${i}`);
    const extraIds: string[] = [];
    for (const u of endpoints) {
      const [row] = await db
        .insert(x402Endpoints)
        .values({
          resourceKey: u,
          resourceUrl: u,
          source: "cdp_bazaar",
          status: "active",
          description: "pdf parse",
          network: "eip155:8453",
        })
        .returning({ id: x402Endpoints.id });
      extraIds.push(row!.id);
      await db.insert(x402EndpointCapabilityTags).values({ endpointId: row!.id, useBucket: "doc-parse" });
    }

    const purchaseAt = new Date(now.getTime() - 2 * 86_400_000);
    const allIds = [ep!.id, ...extraIds];
    for (let i = 0; i < 10; i++) {
      const endpointId = allIds[i % allIds.length]!;
      await db.insert(x402L1Purchases).values({
        endpointId,
        attemptedAt: purchaseAt,
        status: "settled",
        network: "eip155:8453",
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        amountUnits: "1000000",
        spentUnits: "1000000",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
      });
    }

    const body = await loadBucketAggregate(db, { use_bucket: "doc-parse", network: null }, now);
    assert.ok(body);
    assert.equal(body!.listings_n, beforeListings + 4);
    assert.ok((body!.distinct_settled_30d ?? 0) >= 4);
    assert.equal(body!.status, "insufficient_sample");
    assert.equal(body!.price_usd, null);
    assert.match(body!.signature_envelope.signature, /^0x[0-9a-f]{128}$/);
  } finally {
    try {
      await deleteOwnRows(db, host);
    } catch {
      // Table may be absent in a broken local DB. Do not DROP shared tables here.
    }
    await client.end({ timeout: 3 });
  }
});

test("loadBucketAggregate does not count untagged listings in the signed cohort", async (t) => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    t.skip("TEST_DATABASE_URL is not set");
    return;
  }
  installTestKey();
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const postgres = (await import("postgres")).default;
  const schema = await import("@/lib/db/schema");
  const client = postgres(url, { max: 1, idle_timeout: 2, connect_timeout: 5 });
  const db = drizzle(client, { schema });
  const now = new Date("2026-12-19T00:00:00.000Z");
  const host = `wt-p22-infer-${Date.now()}.example`;
  const resourceUrl = `https://${host}/v1/kyc/verify`;
  try {
    await deleteOwnRows(db, host);

    const before = await loadBucketAggregate(db, { use_bucket: "kyc-verify", network: null }, now);
    const beforeN = before?.listings_n ?? 0;

    await db.insert(x402Endpoints).values({
      resourceKey: resourceUrl,
      resourceUrl,
      source: "cdp_bazaar",
      status: "active",
      description: "identity verify",
      network: "eip155:8453",
    });

    const body = await loadBucketAggregate(db, { use_bucket: "kyc-verify", network: null }, now);
    assert.ok(body);
    assert.equal(body!.listings_n, beforeN);
    assert.equal(body!.protect_pass_rate_30d, null);
    assert.match(body!.signature_envelope.signature, /^0x[0-9a-f]{128}$/);
  } finally {
    try {
      await deleteOwnRows(db, host);
    } catch {
      // Keep the shared tag table. Cleanup is limited to this test host.
    }
    await client.end({ timeout: 3 });
  }
});

test("price-reference pg tests insert and delete only their own rows", async (t) => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    t.skip("TEST_DATABASE_URL is not set");
    return;
  }
  installTestKey();
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const postgres = (await import("postgres")).default;
  const schema = await import("@/lib/db/schema");
  const client = postgres(url, { max: 1, idle_timeout: 2, connect_timeout: 5 });
  const db = drizzle(client, { schema });
  const now = new Date("2026-12-19T00:00:00.000Z");
  const host = `wt-p22-ownrows-${Date.now()}.example`;
  const resourceUrl = `https://${host}/v1/weather/forecast`;
  try {
    await deleteOwnRows(db, host);
    await db.insert(x402Endpoints).values({
      resourceKey: resourceUrl,
      resourceUrl,
      source: "cdp_bazaar",
      status: "active",
      description: "weather forecast api",
      network: "eip155:8453",
    });
    const body = await loadBucketAggregate(db, { use_bucket: "weather", network: null }, now);
    assert.ok(body);
    assert.match(body!.signature_envelope.signature, /^0x[0-9a-f]{128}$/);
    const tableRows = await db.execute(sql`SELECT to_regclass('public.x402_endpoint_capability_tags') AS name`);
    assert.ok(String((tableRows as unknown as { name: string | null }[])[0]?.name ?? ""));
  } finally {
    try {
      await deleteOwnRows(db, host);
    } catch {
      // Keep the shared tag table.
    }
    await client.end({ timeout: 3 });
  }
});

test("EURC settled purchases do not affect price_usd median", async (t) => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    t.skip("TEST_DATABASE_URL is not set");
    return;
  }
  installTestKey();
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const postgres = (await import("postgres")).default;
  const schema = await import("@/lib/db/schema");
  const client = postgres(url, { max: 1, idle_timeout: 2, connect_timeout: 5 });
  const db = drizzle(client, { schema });
  const now = new Date("2026-12-19T00:00:00.000Z");
  const usdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const eurc = "0x60a3E35Cc4bA33E8699B11cFa08Cb3788595954C";
  const host = `wt-p22-eurc-${Date.now()}.example`;
  const resourceUrl = `https://${host}/v1/weather/live`;
  try {
    await deleteOwnRows(db, host);

    const endpointIds: string[] = [];
    for (let i = 0; i < 10; i++) {
      const u = i === 0 ? resourceUrl : `https://${host}/edge-${i}`;
      const [row] = await db
        .insert(x402Endpoints)
        .values({
          resourceKey: u,
          resourceUrl: u,
          source: "cdp_bazaar",
          status: "active",
          description: "weather forecast",
          network: "eip155:8453",
        })
        .returning({ id: x402Endpoints.id });
      endpointIds.push(row!.id);
      await db.insert(x402EndpointCapabilityTags).values({ endpointId: row!.id, useBucket: "weather" });
    }

    const purchaseAt = new Date(now.getTime() - 2 * 86_400_000);
    for (const endpointId of endpointIds) {
      await db.insert(x402L1Purchases).values({
        endpointId,
        attemptedAt: purchaseAt,
        status: "settled",
        network: "eip155:8453",
        asset: usdc,
        amountUnits: "1000000",
        spentUnits: "1000000",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
      });
    }
    await db.insert(x402L1Purchases).values({
      endpointId: endpointIds[0]!,
      attemptedAt: purchaseAt,
      status: "settled",
      network: "eip155:8453",
      asset: eurc,
      amountUnits: "99000000",
      spentUnits: "99000000",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
    });

    const body = await loadBucketAggregate(db, { use_bucket: "weather", network: null }, now);
    assert.ok(body);
    assert.equal(body!.status, "ok");
    assert.equal(body!.price_usd!.median, "1.000000");
  } finally {
    try {
      await deleteOwnRows(db, host);
    } catch {
      // Keep the shared tag table.
    }
    await client.end({ timeout: 3 });
  }
});

test("orphan capability tag rows whose endpoint is gone stay out of the signed cohort", async (t) => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    t.skip("TEST_DATABASE_URL is not set");
    return;
  }
  installTestKey();
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const postgres = (await import("postgres")).default;
  const schema = await import("@/lib/db/schema");
  const client = postgres(url, { max: 1, idle_timeout: 2, connect_timeout: 5 });
  const db = drizzle(client, { schema });
  const now = new Date("2026-12-19T00:00:00.000Z");
  const orphanId = randomUUID();
  try {
    const before = await loadBucketAggregate(db, { use_bucket: "doc-parse", network: null }, now);
    const beforeListings = before?.listings_n ?? 0;

    await db.insert(x402EndpointCapabilityTags).values({ endpointId: orphanId, useBucket: "doc-parse" });
    const orphanRows = await db.execute(
      sql`SELECT endpoint_id FROM x402_endpoint_capability_tags WHERE endpoint_id = ${orphanId}::uuid`,
    );
    assert.equal((orphanRows as unknown as { endpoint_id: string }[]).length, 1);

    const body = await loadBucketAggregate(db, { use_bucket: "doc-parse", network: null }, now);
    assert.ok(body);
    assert.equal(body!.listings_n, beforeListings);
    assert.match(body!.signature_envelope.signature, /^0x[0-9a-f]{128}$/);
  } finally {
    try {
      await db.execute(sql`DELETE FROM x402_endpoint_capability_tags WHERE endpoint_id = ${orphanId}::uuid`);
    } catch {
      // Keep the shared tag table. Cleanup is limited to this orphan id.
    }
    await client.end({ timeout: 3 });
  }
});
