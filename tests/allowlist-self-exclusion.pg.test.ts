import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { billingPlanIdFromAuth } from "@/lib/billing/plans";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("allowlist self-exclusion (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "allowlist-self-exclusion-test-pepper";

  async function rowsOf<T>(result: unknown): Promise<T[]> {
    if (Array.isArray(result)) return result as T[];
    if (result && typeof result === "object" && "rows" in result) {
      return (result as { rows: T[] }).rows;
    }
    return [];
  }

  test("Q2=A: payee claim on another key blocks any seller registration", async () => {
    const prevFlag = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    try {
      const { getDb } = await import("@/lib/db/client");
      const schema = await import("@/lib/db/schema");
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { addWatch } = await import("@/lib/watchlist");
      const db = getDb()!;
      await db.execute(
        sql`TRUNCATE api_keys, accounts, watchlist_entries, x402_endpoints, x402_payee_watchers CASCADE`,
      );
      const [owner] = await rowsOf<{ id: string }>(
        await db.execute(sql`INSERT INTO accounts (email) VALUES ('owner@unrelated.example') RETURNING id::text AS id`),
      );
      const sellerA = "claimed.example";
      const sellerB = "other-buyer.example";
      await db.insert(schema.x402Endpoints).values({
        source: "circle_discovery",
        resourceKey: `${sellerA}/api`,
        resourceUrl: `https://${sellerA}/api`,
        method: "GET",
        network: "eip155:8453",
        payTo: "0xclaimedpay",
      });
      await db.insert(schema.x402Endpoints).values({
        source: "circle_discovery",
        resourceKey: `${sellerB}/api`,
        resourceUrl: `https://${sellerB}/api`,
        method: "GET",
        network: "eip155:8453",
        payTo: "0xotherpay",
      });
      const keySeller = await createApiKey({ plan: "pro", userId: owner.id, name: "seller-key" });
      const keyBuyer = await createApiKey({ plan: "pro", userId: owner.id, name: "buyer-key" });
      await db.insert(schema.x402PayeeWatchers).values({
        apiKeyId: keySeller.id,
        wallet: "0xclaimedpay",
      });
      const blocked = await addWatch({
        apiKeyId: keyBuyer.id,
        ownerId: owner.id,
        plan: billingPlanIdFromAuth(keyBuyer.plan),
        targetType: "seller",
        target: sellerB,
      });
      assert.deepEqual(blocked, { error: "seller_self_watch" });
    } finally {
      if (prevFlag === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prevFlag;
    }
  });

  test("email parent domain blocks seller registration", async () => {
    const prevFlag = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    try {
      const { getDb } = await import("@/lib/db/client");
      const schema = await import("@/lib/db/schema");
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { addWatch } = await import("@/lib/watchlist");
      const db = getDb()!;
      await db.execute(sql`TRUNCATE api_keys, accounts, watchlist_entries, x402_endpoints CASCADE`);
      const [owner] = await rowsOf<{ id: string }>(
        await db.execute(sql`INSERT INTO accounts (email) VALUES ('ops@acme.io') RETURNING id::text AS id`),
      );
      await db.insert(schema.x402Endpoints).values({
        source: "circle_discovery",
        resourceKey: "api.acme.io/v1",
        resourceUrl: "https://api.acme.io/v1",
        method: "GET",
        network: "eip155:8453",
        payTo: "0xacmepay",
      });
      const key = await createApiKey({ plan: "pro", userId: owner.id, name: "acme-buyer" });
      const blocked = await addWatch({
        apiKeyId: key.id,
        ownerId: owner.id,
        plan: billingPlanIdFromAuth(key.plan),
        targetType: "seller",
        target: "api.acme.io",
      });
      assert.deepEqual(blocked, { error: "seller_self_watch" });
    } finally {
      if (prevFlag === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prevFlag;
    }
  });

  test("unrelated buyer registers; delivery skipped after payee claim added", async () => {
    const prevFlag = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    try {
      const { getDb } = await import("@/lib/db/client");
      const schema = await import("@/lib/db/schema");
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { addWatch } = await import("@/lib/watchlist");
      const { notifyAllowlistChanges } = await import("@/lib/observatory/allowlist-notify");
      const db = getDb()!;
      await db.execute(
        sql`TRUNCATE api_keys, accounts, watchlist_entries, x402_endpoints, x402_payee_watchers, x402_delisting_events, indexer_checkpoints, webhooks CASCADE`,
      );
      // The first run only sets the starting point (past changes are never sent).
      await notifyAllowlistChanges({ dispatch: async () => {} });
      const [owner] = await rowsOf<{ id: string }>(
        await db.execute(sql`INSERT INTO accounts (email) VALUES ('buyer@plain.example') RETURNING id::text AS id`),
      );
      const host = "plain-seller.example";
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({
          source: "circle_discovery",
          resourceKey: `${host}/api`,
          resourceUrl: `https://${host}/api`,
          method: "GET",
          network: "eip155:8453",
          payTo: "0xplainpay",
        })
        .returning();
      const key = await createApiKey({ plan: "pro", userId: owner.id, name: "plain-buyer" });
      const reg = await addWatch({
        apiKeyId: key.id,
        ownerId: owner.id,
        plan: billingPlanIdFromAuth(key.plan),
        targetType: "seller",
        target: host,
      });
      assert.ok("id" in reg);
      await db.insert(schema.webhooks).values({
        apiKeyId: key.id,
        url: "https://hooks.example.com/vet402",
        secret: "whsec_plain",
        events: ["seller.verdict_changed"],
        active: true,
      });
      await db.insert(schema.x402DelistingEvents).values({
        endpointId: ep.id,
        eventType: "verdict_changed",
        detectedOn: "2026-11-29",
        prevValue: { word: "unverified" },
        newValue: { word: "fail", probedAt: "2026-11-29T12:00:00.000Z" },
      });
      await db.insert(schema.x402PayeeWatchers).values({
        apiKeyId: key.id,
        wallet: "0xplainpay",
      });
      const delivered: string[] = [];
      await notifyAllowlistChanges({
        dispatch: async (apiKeyId) => {
          delivered.push(apiKeyId);
        },
      });
      assert.equal(delivered.length, 0);
    } finally {
      if (prevFlag === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prevFlag;
    }
  });
}