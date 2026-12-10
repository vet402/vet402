import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT } from "@/lib/billing/seller-watch-limits";
import { sellerChangeAlertCreateLimitReached } from "@/lib/watchlist";
import { paidChangeNotifyEnabled } from "@/lib/observatory/paid-change-notify";
import { CHECK_SELLER_WATCH_HINT } from "@/lib/api/check-seller-watch-hint";
import { checkSeller, type McpDeps } from "@/lib/mcp/tools";
import { handleCheck } from "@/lib/api/check-handler";
import { freeSellerWatchUpgradeBody } from "@/lib/billing/seller-watch-upgrade";
import { PRO_USDC_NETWORK, PRO_USDC_PATH, PRO_USDC_PAY_TO, PRO_USDC_PRICE_ATOMIC } from "@/lib/billing/pro-usdc-plan";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

test("free seller watch cap constant is 3 and matches plan helper behavior", () => {
  assert.equal(FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT, 3);
  assert.equal(sellerChangeAlertCreateLimitReached(2, "free"), false);
  assert.equal(sellerChangeAlertCreateLimitReached(3, "free"), true);
});

test("flag off: seller watchlist stays closed", () => {
  const prev = process.env.PAID_CHANGE_NOTIFY;
  delete process.env.PAID_CHANGE_NOTIFY;
  assert.equal(paidChangeNotifyEnabled(), false);
  if (prev === undefined) delete process.env.PAID_CHANGE_NOTIFY;
  else process.env.PAID_CHANGE_NOTIFY = prev;
});

const NOW = new Date("2026-12-09T10:00:00.000Z");

function fakeDeps(found: boolean): McpDeps {
  return {
    now: () => NOW,
    resolve: (async () =>
      found
        ? {
            resource: {
              observatory_id: "00000000-0000-0000-0000-000000000001",
              canonical_url: "https://api.example.org/x",
              method: "GET",
            },
            endpoints: [],
          }
        : { resource: null, endpoints: [] }) as unknown as McpDeps["resolve"],
    decide: (async () => null) as unknown as McpDeps["decide"],
    l1Purchases: async () => [],
    sellerPage: {} as McpDeps["sellerPage"],
    hostExtras: async () => ({}) as never,
  } as unknown as McpDeps;
}

test("flag off: keyless /check and MCP carry no watch entry (answer unchanged)", async () => {
  const prev = process.env.PAID_CHANGE_NOTIFY;
  delete process.env.PAID_CHANGE_NOTIFY;
  try {
    const mcp = await checkSeller(fakeDeps(false), { url: "https://api.example.org/x" });
    assert.equal("watch" in mcp, false);
    const res = await handleCheck(new Request("https://vet402.com/api/v1/check?url=https%3A%2F%2Fapi.example.org%2Fx"), fakeDeps(false));
    assert.equal("watch" in (await res.json()), false);
  } finally {
    if (prev === undefined) delete process.env.PAID_CHANGE_NOTIFY; else process.env.PAID_CHANGE_NOTIFY = prev;
  }
});

test("keyless /check adds watch entry; other fields match MCP check_x402_seller", async () => {
  process.env.PAID_CHANGE_NOTIFY = "1";
  const deps = fakeDeps(false);
  const mcp = await checkSeller(deps, { url: "https://api.example.org/x" });
  assert.deepEqual(mcp.watch, CHECK_SELLER_WATCH_HINT);
  const res = await handleCheck(new Request("https://vet402.com/api/v1/check?url=https%3A%2F%2Fapi.example.org%2Fx"), deps);
  assert.equal(res.status, 200);
  const body = await res.json();
  const { watch, ...restBody } = body;
  const { watch: mcpWatch, ...restMcp } = mcp;
  assert.deepEqual(watch, CHECK_SELLER_WATCH_HINT);
  assert.deepEqual(restBody, JSON.parse(JSON.stringify(restMcp)));
});

test("4th free seller watch returns plan_upgrade_required shape with Pro guidance", () => {
  const body = freeSellerWatchUpgradeBody();
  assert.equal(body.error, "plan_upgrade_required");
  assert.match(body.detail, /\$49\/mo/);
  assert.equal(body.upgrade_plan, "pro");
  assert.match(body.upgrade_url, /\/pricing$/);
  assert.equal(body.x402_url, PRO_USDC_PATH);
  assert.equal(body.x402_url, "/api/v1/billing/pro/usdc");
  assert.equal(body.x402_network, PRO_USDC_NETWORK);
  assert.equal(body.x402_network, "eip155:8453");
  assert.equal(body.x402_asset, "USDC");
  assert.equal(body.x402_amount, PRO_USDC_PRICE_ATOMIC);
  assert.equal(body.x402_amount, "49000000");
  assert.equal(body.x402_pay_to, PRO_USDC_PAY_TO);
  assert.equal(body.x402_pay_to, "0x6777E11fB0A7917b8110B7dab9188AA3F6D23986");
});

if (!TEST_DB) {
  test("free seller watch DB cases (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "watch-free-seller-test-pepper";

  async function seedSellerHost(resourceKey: string, payTo: string) {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const db = getDb()!;
    await db
      .insert(schema.x402Endpoints)
      .values({
        source: "circle_discovery",
        resourceKey,
        resourceUrl: `https://${resourceKey}`,
        method: "GET",
        network: "eip155:8453",
        payTo,
      })
      .onConflictDoNothing();
  }

  test("flag on: free key registers 3 sellers; 4th is plan_upgrade_required", async () => {
    const prevFlag = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    try {
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { addWatch } = await import("@/lib/watchlist");
      const { getDb } = await import("@/lib/db/client");
      const schema = await import("@/lib/db/schema");
      const db = getDb()!;
      await db.execute(sql`TRUNCATE api_keys, accounts, watchlist_entries, x402_endpoints CASCADE`);
      for (let i = 0; i < FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT; i++) {
        await seedSellerHost(`free-watch-${i}.example/api`, `0xpay${i}`);
      }
      await seedSellerHost(`free-watch-extra.example/api`, "0xpayx");
      const [account] = await db.insert(schema.accounts).values({ email: "free-watch@example.com", plan: "free" }).returning();
      const freeKey = await createApiKey({ plan: "free", userId: account!.id, name: "free-watch" });
      const plan = "free" as const;
      for (let i = 0; i < FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT; i++) {
        const ok = await addWatch({
          apiKeyId: freeKey.id,
          ownerId: account!.id,
          plan,
          targetType: "seller",
          target: `free-watch-${i}.example`,
        });
        assert.ok("id" in ok, `seller ${i}`);
      }
      const fourth = await addWatch({
        apiKeyId: freeKey.id,
        ownerId: account!.id,
        plan,
        targetType: "seller",
        target: "free-watch-extra.example",
      });
      assert.deepEqual(fourth, { error: "plan_upgrade_required" });
    } finally {
      if (prevFlag === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prevFlag;
    }
  });

  test("flag on: payto_changed notifies once by email and webhook across two scans", async () => {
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
        sql`TRUNCATE api_keys, accounts, watchlist_entries, webhooks, x402_endpoints, x402_delisting_events, indexer_checkpoints CASCADE`,
      );
      await notifyAllowlistChanges({ dispatch: async () => {} });
      await seedSellerHost("notify-free.example/api", "0xoldpay");
      const [account] = await db.insert(schema.accounts).values({ email: "notify@example.com", plan: "free" }).returning();
      const key = await createApiKey({ plan: "free", userId: account!.id });
      await addWatch({
        apiKeyId: key.id,
        ownerId: account!.id,
        plan: "free",
        targetType: "seller",
        target: "notify-free.example",
      });
      await db.insert(schema.webhooks).values({
        apiKeyId: key.id,
        url: "https://hooks.example.com/vet402",
        secret: "whsec_test_watch_free",
        events: ["endpoint.payto_changed"],
        active: true,
      });
      const [ep] = await db.select({ id: schema.x402Endpoints.id }).from(schema.x402Endpoints).limit(1);
      await db.insert(schema.x402DelistingEvents).values({
        endpointId: ep!.id,
        eventType: "payto_changed",
        detectedOn: "2026-12-09",
        prevValue: { payTo: "0xoldpay" },
        newValue: { payTo: "0xnewpay" },
      });
      let mailCount = 0;
      let hookCount = 0;
      const run = () =>
        notifyAllowlistChanges({
          dispatch: async () => {
            hookCount++;
          },
          sendMail: async () => {
            mailCount++;
            return { sent: true, id: "mock" };
          },
        });
      await run();
      await run();
      assert.equal(mailCount, 1);
      assert.equal(hookCount, 1);
    } finally {
      if (prevFlag === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prevFlag;
    }
  });

  test("flag off: free key cannot add seller watch", async () => {
    const prevFlag = process.env.PAID_CHANGE_NOTIFY;
    delete process.env.PAID_CHANGE_NOTIFY;
    try {
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { addWatch } = await import("@/lib/watchlist");
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await db.execute(sql`TRUNCATE api_keys, accounts, watchlist_entries, x402_endpoints CASCADE`);
      await seedSellerHost("flag-off.example/api", "0xpay");
      const key = await createApiKey({ plan: "free", name: "flag-off" });
      const blocked = await addWatch({
        apiKeyId: key.id,
        ownerId: key.id,
        plan: "free",
        targetType: "seller",
        target: "flag-off.example",
      });
      assert.deepEqual(blocked, { error: "unsupported_target_type" });
    } finally {
      if (prevFlag === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prevFlag;
    }
  });
}