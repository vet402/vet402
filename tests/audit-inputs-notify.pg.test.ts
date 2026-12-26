import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { billingPlanIdFromAuth } from "@/lib/billing/plans";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("audit-inputs notify (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "audit-inputs-notify-pepper";

  test("allowlist-notify の lease は同時に1本だけ取れる", async () => {
    const { getDb } = await import("@/lib/db/client");
    await getDb()!.execute(sql`TRUNCATE job_leases`);
    const { acquireLeaseFailClosed } = await import("@/lib/cron/lease-fail-closed");
    const first = await acquireLeaseFailClosed("audit-inputs-lease", 30);
    assert.equal(first.acquired, true);
    const second = await acquireLeaseFailClosed("audit-inputs-lease", 30);
    assert.equal(second.acquired, false);
    if (first.acquired) await first.release();
  });

  test("送った変化は次の回で送らない（カーソルが進む）", async () => {
    const prevFlag = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    try {
      const { getDb } = await import("@/lib/db/client");
      const schema = await import("@/lib/db/schema");
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { addWatch } = await import("@/lib/watchlist");
      const { insertProbeWithTransition } = await import("@/lib/observatory/probe-transition");
      const { createWebhook } = await import("@/lib/webhooks");
      const { notifyAllowlistChanges } = await import("@/lib/observatory/allowlist-notify");

      const db = getDb()!;
      await db.execute(
        sql`TRUNCATE api_keys, watchlist_entries, webhooks, x402_endpoints, x402_l0_probes, x402_delisting_events, indexer_checkpoints, job_leases CASCADE`,
      );
      await notifyAllowlistChanges({ dispatch: async () => {} });

      const host = "audit-notify.example";
      const mkEp = async (suffix: string) => {
        const [ep] = await db
          .insert(schema.x402Endpoints)
          .values({
            source: "circle_discovery",
            resourceKey: `${host}/api-${suffix}`,
            resourceUrl: `https://${host}/api-${suffix}`,
            method: "GET",
            network: "eip155:8453",
            payTo: `0x${suffix.repeat(40)}`.slice(0, 42),
          })
          .returning();
        return ep!;
      };
      const ep = await mkEp("1");
      const buyer = await createApiKey({ plan: "pro", name: "audit-buyer" });
      await addWatch({
        apiKeyId: buyer.id,
        ownerId: buyer.id,
        plan: billingPlanIdFromAuth(buyer.plan),
        targetType: "seller",
        target: host,
      });
      await createWebhook({
        apiKeyId: buyer.id,
        plan: billingPlanIdFromAuth(buyer.plan),
        url: "https://hooks.example.com/vet402",
        events: ["seller.verdict_changed"],
      });

      await insertProbeWithTransition(db, { endpointId: ep.id, method: "GET", verdict: "fail" });
      await insertProbeWithTransition(db, { endpointId: ep.id, method: "GET", verdict: "fail" });

      const first = await notifyAllowlistChanges({ dispatch: async () => [{ ok: true, latencyMs: 1, eventId: "e1" }] });
      assert.equal(first.dispatched, 1);
      const second = await notifyAllowlistChanges({ dispatch: async () => [{ ok: true, latencyMs: 1, eventId: "e2" }] });
      assert.equal(second.dispatched, 0);
      assert.equal(second.processed, 0);
    } finally {
      if (prevFlag === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prevFlag;
    }
  });
}