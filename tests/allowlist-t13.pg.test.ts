import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { billingPlanIdFromAuth } from "@/lib/billing/plans";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("allowlist T13 (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "allowlist-t13-test-pepper";

  test("T13: probe fails → change row → cron delivers once with valid signature", async () => {
    const prevFlag = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    try {
      const { getDb } = await import("@/lib/db/client");
      const schema = await import("@/lib/db/schema");
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { addWatch } = await import("@/lib/watchlist");
      const { createWebhook, setWebhookDeliveryForTests, verifyWebhookSignature } = await import("@/lib/webhooks");
      const { insertProbeWithTransition } = await import("@/lib/observatory/probe-transition");
      const { notifyAllowlistChanges } = await import("@/lib/observatory/allowlist-notify");
      const { listObservatoryChanges } = await import("@/lib/observatory/changes-feed");

      const db = getDb()!;
      await db.execute(
        sql`TRUNCATE api_keys, watchlist_entries, webhooks, x402_endpoints, x402_l0_probes, x402_delisting_events, indexer_checkpoints CASCADE`,
      );
      // The first run only sets the starting point (past changes are never sent).
      await notifyAllowlistChanges({ dispatch: async () => {} });

      const host = "t13.example";
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({
          source: "circle_discovery",
          resourceKey: `${host}/api`,
          resourceUrl: `https://${host}/api`,
          method: "GET",
          network: "eip155:8453",
          payTo: "0xt13pay",
        })
        .returning();

      const buyer = await createApiKey({ plan: "pro", name: "t13-buyer" });
      await addWatch({
        apiKeyId: buyer.id,
        ownerId: buyer.id,
        plan: billingPlanIdFromAuth(buyer.plan),
        targetType: "seller",
        target: host,
      });

      const hook = await createWebhook({
        apiKeyId: buyer.id,
        plan: billingPlanIdFromAuth(buyer.plan),
        url: "https://hooks.example.com/vet402",
        events: ["seller.verdict_changed"],
      });
      assert.ok("secret" in hook);

      await insertProbeWithTransition(db, { endpointId: ep.id, method: "GET", verdict: "fail" });
      await insertProbeWithTransition(db, { endpointId: ep.id, method: "GET", verdict: "fail" });

      const changes = await listObservatoryChanges({ host, limit: 5 });
      assert.equal(changes.length, 1);
      const changeRow = changes[0]!;

      type Captured = { body: string; sig: string; data: unknown };
      const captured: Captured[] = [];
      setWebhookDeliveryForTests({
        resolve: async () => [{ address: "93.184.216.34", family: 4 }],
        post: async (_url, _ip, body, headers) => {
          const parsed = JSON.parse(body) as { data: unknown };
          captured.push({
            body,
            sig: headers["Vouch-Signature"] ?? "",
            data: parsed.data,
          });
          return true;
        },
      });

      const first = await notifyAllowlistChanges();
      assert.equal(first.dispatched, 1);
      assert.equal(captured.length, 1);
      assert.deepEqual(captured[0]!.data, changeRow);
      const sigHeader = captured[0]!.sig;
      const tPart = sigHeader.match(/t=(\d+)/)?.[1];
      assert.ok(tPart);
      assert.equal(
        verifyWebhookSignature(hook.secret, captured[0]!.body, sigHeader, Number(tPart)),
        true,
      );

      const second = await notifyAllowlistChanges();
      assert.equal(second.dispatched, 0);
      assert.equal(captured.length, 1);

      setWebhookDeliveryForTests(null);
    } finally {
      if (prevFlag === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prevFlag;
    }
  });
}