// P1（2026-12-13）: 売り手の一括登録を、本物の Postgres で通す。単発の addWatch と同じ上限・同じ確かめで止まること。
import assert from "node:assert/strict";
import { test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { billingPlanIdFromAuth } from "@/lib/billing/plans";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("watchlist sellers bulk (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "watchlist-sellers-bulk-test-pepper";

  async function seed(n: number) {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE api_keys, watchlist_entries, x402_endpoints CASCADE`);
    await db.insert(schema.x402Endpoints).values(
      Array.from({ length: n }, (_, i) => ({
        source: "circle_discovery",
        resourceKey: `bulk-seller-${i}.example/api`,
        resourceUrl: `https://bulk-seller-${i}.example/api`,
        method: "GET",
        network: "eip155:8453",
        payTo: `0xbulk${i}`,
      })),
    );
    return { db, schema };
  }

  async function withFlag<T>(fn: () => Promise<T>): Promise<T> {
    const prev = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    try {
      return await fn();
    } finally {
      if (prev === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prev;
    }
  }

  test("pro key: 一括で上限 50 まで足し、残りは limit_reached・重複/不明/登録済み/不正は先に分ける", () =>
    withFlag(async () => {
      const { db, schema } = await seed(60);
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { addWatch, addSellerWatchesBulk } = await import("@/lib/watchlist");
      const key = await createApiKey({ plan: "pro", name: "bulk-pro" });
      const plan = billingPlanIdFromAuth(key.plan);
      // 2 件は前から登録済み
      for (const i of [0, 1]) {
        const r = await addWatch({ apiKeyId: key.id, ownerId: key.id, plan, targetType: "seller", target: `bulk-seller-${i}.example` });
        assert.ok("id" in r);
      }
      const hosts = [
        "bulk-seller-0.example", // already_watched
        "https://bulk-seller-2.example/api?x=1", // added（URL から host）
        "bulk-seller-2.example", // duplicate_in_request
        "unknown-seller.example", // seller_not_found
        "not a host", // invalid_host
        ...Array.from({ length: 55 }, (_, i) => `bulk-seller-${i + 3}.example/api`),
      ];
      const r = await addSellerWatchesBulk({ apiKeyId: key.id, ownerId: key.id, plan, targets: hosts });
      assert.ok(!("error" in r), JSON.stringify(r).slice(0, 200));
      if ("error" in r) return;
      const by = (s: string) => r.results.filter((x) => x.status === s).length;
      assert.equal(r.results.length, hosts.length, "全件に結果がある");
      assert.equal(r.results[0]!.status, "already_watched");
      assert.ok(r.results[0]!.id, "登録済みは既存の id を返す");
      assert.equal(r.results[1]!.status, "added");
      assert.equal(r.results[1]!.host, "bulk-seller-2.example");
      assert.equal(r.results[2]!.status, "duplicate_in_request");
      assert.equal(r.results[3]!.status, "seller_not_found");
      assert.equal(r.results[4]!.status, "invalid_host");
      assert.equal(by("added"), 48, "2 件登録済み + 48 件で上限 50");
      assert.equal(by("limit_reached"), 55 - 47, "上限の後は書かずに limit_reached");
      assert.deepEqual({ used: r.used, limit: r.limit }, { used: 50, limit: 50 });
      const rows = await db.select().from(schema.watchlistEntries).where(eq(schema.watchlistEntries.apiKeyId, key.id));
      assert.equal(rows.filter((x) => x.targetType === "seller").length, 50, "DB の行も 50 で止まる");
    }));

  test("scale key: 1 回 100 件を全部足せる（上限 500 の内）", () =>
    withFlag(async () => {
      await seed(100);
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { addSellerWatchesBulk } = await import("@/lib/watchlist");
      const key = await createApiKey({ plan: "scale", name: "bulk-scale" });
      const r = await addSellerWatchesBulk({
        apiKeyId: key.id,
        ownerId: key.id,
        plan: billingPlanIdFromAuth(key.plan),
        targets: Array.from({ length: 100 }, (_, i) => `bulk-seller-${i}.example`),
      });
      assert.ok(!("error" in r));
      if ("error" in r) return;
      assert.equal(r.results.filter((x) => x.status === "added").length, 100);
      assert.deepEqual({ used: r.used, limit: r.limit }, { used: 100, limit: 500 });
    }));

  test("free key: 上限 3 で止まり、残りは limit_reached", () =>
    withFlag(async () => {
      await seed(5);
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { addSellerWatchesBulk } = await import("@/lib/watchlist");
      const key = await createApiKey({ plan: "free", name: "bulk-free" });
      const r = await addSellerWatchesBulk({
        apiKeyId: key.id,
        ownerId: key.id,
        plan: billingPlanIdFromAuth(key.plan),
        targets: Array.from({ length: 5 }, (_, i) => `bulk-seller-${i}.example`),
      });
      assert.ok(!("error" in r));
      if ("error" in r) return;
      assert.deepEqual(r.results.map((x) => x.status), ["added", "added", "added", "limit_reached", "limit_reached"]);
    }));

  test("flag off: 一括登録は受けない（単発と同じ）", async () => {
    const prev = process.env.PAID_CHANGE_NOTIFY;
    delete process.env.PAID_CHANGE_NOTIFY;
    try {
      await seed(1);
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { addSellerWatchesBulk } = await import("@/lib/watchlist");
      const key = await createApiKey({ plan: "scale", name: "bulk-off" });
      const r = await addSellerWatchesBulk({ apiKeyId: key.id, ownerId: key.id, plan: "scale", targets: ["bulk-seller-0.example"] });
      assert.deepEqual(r, { error: "unsupported_target_type" });
    } finally {
      if (prev !== undefined) process.env.PAID_CHANGE_NOTIFY = prev;
    }
  });
}
