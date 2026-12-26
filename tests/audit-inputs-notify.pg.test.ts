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
    const first = await acquireLeaseFailClosed("allowlist-notify", 30);
    assert.equal(first.acquired, true);
    const second = await acquireLeaseFailClosed("allowlist-notify", 30);
    assert.equal(second.acquired, false);
    if (first.acquired) await first.release();
  });

  test("allowlist-notify と notify-subscribers の lease は同時 2 本ずつで 1 本だけ取れる", async () => {
    const { getDb } = await import("@/lib/db/client");
    await getDb()!.execute(sql`TRUNCATE job_leases`);
    const { acquireLeaseFailClosed } = await import("@/lib/cron/lease-fail-closed");
    const [a1, a2] = await Promise.all([
      acquireLeaseFailClosed("allowlist-notify", 30),
      acquireLeaseFailClosed("allowlist-notify", 30),
    ]);
    const [s1, s2] = await Promise.all([
      acquireLeaseFailClosed("notify-subscribers", 30),
      acquireLeaseFailClosed("notify-subscribers", 30),
    ]);
    assert.equal([a1.acquired, a2.acquired].filter(Boolean).length, 1);
    assert.equal([s1.acquired, s2.acquired].filter(Boolean).length, 1);
    if (a1.acquired) await a1.release();
    if (s1.acquired) await s1.release();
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

  test("2 件目で dispatch が例外の次の回は 1 件目を送らない", async () => {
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

      const host = "audit-notify-two.example";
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
      const epA = await mkEp("a");
      const epB = await mkEp("b");
      const buyer = await createApiKey({ plan: "pro", name: "audit-buyer-two" });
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

      await insertProbeWithTransition(db, { endpointId: epA.id, method: "GET", verdict: "fail" });
      await insertProbeWithTransition(db, { endpointId: epA.id, method: "GET", verdict: "pass" });
      await insertProbeWithTransition(db, { endpointId: epB.id, method: "GET", verdict: "fail" });
      await insertProbeWithTransition(db, { endpointId: epB.id, method: "GET", verdict: "pass" });

      let calls = 0;
      const boom = async () => {
        calls++;
        if (calls === 2) throw new Error("dispatch failed on second event");
        return [{ ok: true, latencyMs: 1, eventId: `e${calls}` }];
      };
      const mailOk = async () => ({ sent: true as const, id: "audit-mail" });
      await assert.rejects(() => notifyAllowlistChanges({ dispatch: boom, sendMail: mailOk }));

      calls = 0;
      const retry = await notifyAllowlistChanges({
        dispatch: async () => {
          calls++;
          return [{ ok: true, latencyMs: 1, eventId: "retry" }];
        },
        sendMail: mailOk,
      });
      assert.equal(calls, 1);
      assert.equal(retry.dispatched, 1);
    } finally {
      if (prevFlag === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prevFlag;
    }
  });
}