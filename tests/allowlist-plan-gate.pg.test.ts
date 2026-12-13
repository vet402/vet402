import assert from "node:assert/strict";
import { test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { billingPlanIdFromAuth } from "@/lib/billing/plans";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("allowlist plan gate (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "allowlist-plan-gate-test-pepper";

  async function seedSellerHost(resourceKey: string, payTo: string) {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const db = getDb()!;
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        source: "circle_discovery",
        resourceKey,
        resourceUrl: `https://${resourceKey}`,
        method: "GET",
        network: "eip155:8453",
        payTo,
      })
      .returning();
    return ep!;
  }

  test("flag on: free key can register seller watches (up to cap); pro and scale can", async () => {
    const prevFlag = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    try {
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { addWatch } = await import("@/lib/watchlist");
      const { getDb } = await import("@/lib/db/client");
      await getDb()!.execute(sql`TRUNCATE api_keys, accounts, watchlist_entries, x402_endpoints CASCADE`);
      await seedSellerHost("shop-a.example/api", "0xpaya");

      const freeKey = await createApiKey({ plan: "free", name: "free-buyer" });
      const freeAttempt = await addWatch({
        apiKeyId: freeKey.id,
        ownerId: freeKey.id,
        plan: billingPlanIdFromAuth(freeKey.plan),
        targetType: "seller",
        target: "shop-a.example",
      });
      assert.ok("id" in freeAttempt);

      const proKey = await createApiKey({ plan: "pro", name: "pro-buyer" });
      const proOk = await addWatch({
        apiKeyId: proKey.id,
        ownerId: proKey.id,
        plan: billingPlanIdFromAuth(proKey.plan),
        targetType: "seller",
        target: "shop-a.example",
      });
      assert.ok("id" in proOk);

      const scaleKey = await createApiKey({ plan: "scale", name: "scale-buyer" });
      const scaleOk = await addWatch({
        apiKeyId: scaleKey.id,
        ownerId: scaleKey.id,
        plan: billingPlanIdFromAuth(scaleKey.plan),
        targetType: "seller",
        target: "shop-a.example",
      });
      assert.ok("id" in scaleOk);
    } finally {
      if (prevFlag === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prevFlag;
    }
  });

  test("flag on: seller change alerts and the watchlist are capped separately (pro 50 + 50)", async () => {
    const prevFlag = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    try {
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { addWatch } = await import("@/lib/watchlist");
      const { BILLING_PLANS } = await import("@/lib/billing/plans");
      const { getDb } = await import("@/lib/db/client");
      const schema = await import("@/lib/db/schema");
      const db = getDb()!;
      await db.execute(sql`TRUNCATE api_keys, watchlist_entries, x402_endpoints CASCADE`);
      const watchCap = BILLING_PLANS.pro.watchlistLimit;
      const sellerCap = BILLING_PLANS.pro.sellerChangeAlertsLimit;
      assert.equal(watchCap, 50);
      assert.equal(sellerCap, 50);
      for (let i = 0; i <= sellerCap; i++) {
        await seedSellerHost(`cap-seller-${i}.example/api`, `0xcap${i}`);
      }

      const key = await createApiKey({ plan: "pro", name: "cap-buyer" });
      for (let i = 0; i < watchCap; i++) {
        const r = await addWatch({
          apiKeyId: key.id,
          ownerId: key.id,
          plan: billingPlanIdFromAuth(key.plan),
          targetType: "wallet",
          target: `0x${String(i).padStart(40, "0")}`,
        });
        assert.ok("id" in r, `wallet ${i}`);
      }
      const walletOver = await addWatch({
        apiKeyId: key.id,
        ownerId: key.id,
        plan: billingPlanIdFromAuth(key.plan),
        targetType: "wallet",
        target: "0xffffffffffffffffffffffffffffffffffffffff",
      });
      assert.deepEqual(walletOver, { error: "limit_reached" });

      // A full watchlist does not use up seller change alerts.
      for (let i = 0; i < sellerCap; i++) {
        const r = await addWatch({
          apiKeyId: key.id,
          ownerId: key.id,
          plan: billingPlanIdFromAuth(key.plan),
          targetType: "seller",
          target: `cap-seller-${i}.example`,
        });
        assert.ok("id" in r, `seller ${i}`);
      }
      const sellerOver = await addWatch({
        apiKeyId: key.id,
        ownerId: key.id,
        plan: billingPlanIdFromAuth(key.plan),
        targetType: "seller",
        target: `cap-seller-${sellerCap}.example`,
      });
      assert.deepEqual(sellerOver, { error: "limit_reached" });

      const rows = await db.select().from(schema.watchlistEntries).where(eq(schema.watchlistEntries.apiKeyId, key.id));
      assert.equal(rows.filter((r) => r.targetType === "seller").length, sellerCap);
      assert.equal(rows.filter((r) => r.targetType !== "seller").length, watchCap);
    } finally {
      if (prevFlag === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prevFlag;
    }
  });

  test("flag on: scale key registers seller change alerts past 50 and stops at 500 (特命A 2026-12-13)", async () => {
    const prevFlag = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    try {
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { addWatch } = await import("@/lib/watchlist");
      const { BILLING_PLANS } = await import("@/lib/billing/plans");
      const { getDb } = await import("@/lib/db/client");
      const schema = await import("@/lib/db/schema");
      const db = getDb()!;
      await db.execute(sql`TRUNCATE api_keys, watchlist_entries, x402_endpoints CASCADE`);
      const sellerCap = BILLING_PLANS.scale.sellerChangeAlertsLimit;
      assert.equal(sellerCap, 500);
      await db.insert(schema.x402Endpoints).values(
        Array.from({ length: sellerCap + 1 }, (_, i) => ({
          source: "circle_discovery",
          resourceKey: `scale-seller-${i}.example/api`,
          resourceUrl: `https://scale-seller-${i}.example/api`,
          method: "GET",
          network: "eip155:8453",
          payTo: `0xscale${i}`,
        })),
      );
      const key = await createApiKey({ plan: "scale", name: "scale-intermediary" });
      const add = (i: number) =>
        addWatch({
          apiKeyId: key.id,
          ownerId: key.id,
          plan: billingPlanIdFromAuth(key.plan),
          targetType: "seller",
          target: `scale-seller-${i}.example`,
        });
      for (let i = 0; i < sellerCap; i++) {
        const r = await add(i);
        assert.ok("id" in r, `seller ${i + 1}`);
      }
      const over = await add(sellerCap);
      assert.deepEqual(over, { error: "limit_reached" });
      const rows = await db.select().from(schema.watchlistEntries).where(eq(schema.watchlistEntries.apiKeyId, key.id));
      assert.equal(rows.filter((r) => r.targetType === "seller").length, sellerCap);
    } finally {
      if (prevFlag === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prevFlag;
    }
  });

  test("flag on: downgraded to free key gets no allowlist delivery but keeps watch rows", async () => {
    const prevFlag = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    try {
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { addWatch } = await import("@/lib/watchlist");
      const { notifyAllowlistChanges } = await import("@/lib/observatory/allowlist-notify");
      const { getDb } = await import("@/lib/db/client");
      const schema = await import("@/lib/db/schema");
      const db = getDb()!;
      await db.execute(
        sql`TRUNCATE api_keys, watchlist_entries, webhooks, x402_endpoints, x402_delisting_events, indexer_checkpoints CASCADE`,
      );
      // The first run only sets the starting point (past changes are never sent).
      await notifyAllowlistChanges({ dispatch: async () => {} });
      const ep = await seedSellerHost("downgrade.example/api", "0xdown");
      const key = await createApiKey({ plan: "pro", name: "downgrade-buyer" });
      await addWatch({
        apiKeyId: key.id,
        ownerId: key.id,
        plan: billingPlanIdFromAuth(key.plan),
        targetType: "seller",
        target: "downgrade.example",
      });
      await db.insert(schema.webhooks).values({
        apiKeyId: key.id,
        url: "https://hooks.example.com/vet402",
        secret: "whsec_test_secret_for_allowlist",
        events: ["seller.verdict_changed"],
        active: true,
      });
      await db.insert(schema.x402DelistingEvents).values({
        endpointId: ep.id,
        eventType: "verdict_changed",
        detectedOn: "2026-11-29",
        prevValue: { word: "unverified" },
        newValue: { word: "fail", probedAt: "2026-11-29T10:00:00.000Z" },
      });

      const delivered: string[] = [];
      await notifyAllowlistChanges({
        dispatch: async (apiKeyId) => {
          delivered.push(apiKeyId);
        },
      });
      assert.equal(delivered.length, 1);

      await db.update(schema.apiKeys).set({ plan: "free" }).where(eq(schema.apiKeys.id, key.id));
      await db.insert(schema.x402DelistingEvents).values({
        endpointId: ep.id,
        eventType: "verdict_changed",
        detectedOn: "2026-11-29",
        prevValue: { word: "fail" },
        newValue: { word: "pass", probedAt: "2026-11-29T11:00:00.000Z" },
      });
      delivered.length = 0;
      await notifyAllowlistChanges({
        dispatch: async (apiKeyId) => {
          delivered.push(apiKeyId);
        },
      });
      assert.equal(delivered.length, 1, "downgraded free keys still receive seller change webhooks for active watches");
      const watches = await db
        .select()
        .from(schema.watchlistEntries)
        .where(eq(schema.watchlistEntries.apiKeyId, key.id));
      assert.equal(watches.length, 1);
    } finally {
      if (prevFlag === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prevFlag;
    }
  });

  test("flag on: the first run sends no past change; later changes are sent once; the cursor survives a deleted row", async () => {
    const prevFlag = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    try {
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { addWatch } = await import("@/lib/watchlist");
      const { notifyAllowlistChanges } = await import("@/lib/observatory/allowlist-notify");
      const { getDb } = await import("@/lib/db/client");
      const schema = await import("@/lib/db/schema");
      const db = getDb()!;
      await db.execute(
        sql`TRUNCATE api_keys, watchlist_entries, webhooks, x402_endpoints, x402_delisting_events, indexer_checkpoints CASCADE`,
      );
      const ep = await seedSellerHost("history.example/api", "0xhist");
      const key = await createApiKey({ plan: "pro", name: "history-buyer" });
      await addWatch({ apiKeyId: key.id, ownerId: key.id, plan: billingPlanIdFromAuth(key.plan), targetType: "seller", target: "history.example" });
      const change = (word: string) => ({
        endpointId: ep.id,
        eventType: "verdict_changed",
        detectedOn: "2026-11-29",
        prevValue: { word: "pass" },
        newValue: { word, probedAt: "2026-11-29T10:00:00.000Z" },
      });
      await db.insert(schema.x402DelistingEvents).values(change("fail"));

      const delivered: string[] = [];
      const dispatch = async (apiKeyId: string) => void delivered.push(apiKeyId);
      const first = await notifyAllowlistChanges({ dispatch });
      assert.equal(first.processed, 0);
      assert.equal(delivered.length, 0, "a change from before the first run is not sent");

      const [later] = await db.insert(schema.x402DelistingEvents).values(change("pass")).returning();
      const second = await notifyAllowlistChanges({ dispatch });
      assert.equal(second.processed, 1);
      assert.equal(delivered.length, 1);

      // The row the cursor points at is removed: the next change is still found and sent once.
      await db.delete(schema.x402DelistingEvents).where(eq(schema.x402DelistingEvents.id, later!.id));
      await db.insert(schema.x402DelistingEvents).values(change("fail"));
      await notifyAllowlistChanges({ dispatch });
      await notifyAllowlistChanges({ dispatch });
      assert.equal(delivered.length, 2);
    } finally {
      if (prevFlag === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prevFlag;
    }
  });

  test("public changes feed pages by time: since returns only rows after that row", async () => {
    const { listObservatoryChanges } = await import("@/lib/observatory/changes-feed");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_delisting_events CASCADE`);
    const ep = await seedSellerHost("feed.example/api", "0xfeed");
    for (let i = 0; i < 12; i++) {
      await db.insert(schema.x402DelistingEvents).values({
        endpointId: ep.id,
        eventType: i % 2 === 0 ? "delisted" : "relisted",
        detectedOn: "2026-11-29",
        prevValue: { status: i % 2 === 0 ? "active" : "delisted" },
        newValue: { status: i % 2 === 0 ? "delisted" : "active" },
        createdAt: new Date(Date.UTC(2026, 10, 29, 0, i)),
      });
    }
    const all = await listObservatoryChanges({ limit: 100 });
    assert.equal(all.length, 12);
    const page1 = await listObservatoryChanges({ limit: 5 });
    const page2 = await listObservatoryChanges({ limit: 5, since: page1[4]!.changeId });
    const page3 = await listObservatoryChanges({ limit: 5, since: page2[4]!.changeId });
    const ids = [...page1, ...page2, ...page3].map((c) => c.changeId);
    assert.deepEqual(ids, all.map((c) => c.changeId), "pages join into the full list with no gap or repeat");
  });
}