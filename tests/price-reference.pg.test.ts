import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { generateKeyPairSync } from "node:crypto";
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
  try {
  const host = `wt-p22-price-${Date.now()}.example`;
  const resourceUrl = `https://${host}/v1/pdf/parse`;

  const before = await loadBucketAggregate(db, { use_bucket: "doc-parse", network: null }, now);
  const beforeListings = before?.listings_n ?? 0;

  await db.execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id IN (SELECT id FROM x402_endpoints WHERE resource_url = ${resourceUrl})`);
  await db.execute(sql`DELETE FROM x402_endpoint_capability_tags WHERE endpoint_id IN (SELECT id FROM x402_endpoints WHERE resource_url = ${resourceUrl})`);
  await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_url = ${resourceUrl}`);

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
    await client.end({ timeout: 3 });
  }
});

test("loadBucketAggregate infers use_bucket when capability tag rows are absent", async (t) => {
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
  try {
    const host = `wt-p22-infer-${Date.now()}.example`;
    const resourceUrl = `https://${host}/v1/kyc/verify`;

    await db.execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id IN (SELECT id FROM x402_endpoints WHERE resource_url = ${resourceUrl})`);
    await db.execute(sql`DELETE FROM x402_endpoint_capability_tags WHERE endpoint_id IN (SELECT id FROM x402_endpoints WHERE resource_url = ${resourceUrl})`);
    await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_url = ${resourceUrl}`);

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
    assert.equal(body!.listings_n, beforeN + 1);
    assert.match(body!.signature_envelope.signature, /^0x[0-9a-f]{128}$/);
  } finally {
    await client.end({ timeout: 3 });
  }
});