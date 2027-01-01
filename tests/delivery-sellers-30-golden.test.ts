// window_days 無し・30 は同じ答え（as_of を除く）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { __setDbForTests } from "@/lib/db/client";
import { ipRateLimits } from "@/lib/db/schema";

delete process.env.DATABASE_URL;
process.env.PROXY_HEADER_SOURCE = "generic";

test("window_days omitted and window_days=30 return identical JSON except as_of", async () => {
  const stub = {
    as_of: "2026-12-01T00:00:00.000Z",
    window_days: 30,
    method_url: "https://vet402.com/observatory/methodology",
    license: "CC-BY-4.0",
    license_url: "https://creativecommons.org/licenses/by/4.0/",
    rate_formula: "v1.1-wilson95" as const,
    row_count: 1,
    total_rows: 1,
    next_cursor: null,
    rows: [
      {
        url: "https://golden.example/api",
        method: "GET",
        network: "eip155:8453",
        price_usd: 0.01,
        listed_in: "bazaar" as const,
        bazaar_payers_30d: null,
        paid_attempts_30d: 2,
        delivered_30d: 1,
        settled_not_delivered_30d: 1,
        last_attempt_at_30d: "2026-11-28T00:00:00.000Z",
        last_delivered_at: "2026-11-27T00:00:00.000Z",
        last_delivered_at_30d: "2026-11-27T00:00:00.000Z",
        last_delivered_network_30d: "eip155:8453",
        last_delivered_pay_to_30d: "0x1111111111111111111111111111111111111111",
        last_delivered_tx_30d: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        delivery_rate_lower_bps_30d: 0,
        delivery_rate_band_30d: "insufficient" as const,
        record_url: "https://vet402.com/observatory/e/00000000-0000-4000-8000-000000000099",
      },
    ],
  };
  const { setDeliveryFeedCachedForTest } = await import("@/lib/delivery/cached");
  const buckets = new Map<string, { count: number; resetAt: Date }>();
  __setDbForTests({
    insert: (table: unknown) => ({
      values: (v: { bucketKey: string; count: number; resetAt: Date }) => ({
        onConflictDoUpdate: () => ({
          returning: async () => {
            assert.equal(table, ipRateLimits);
            const now = Date.now();
            const cur = buckets.get(v.bucketKey);
            const next =
              !cur || cur.resetAt.getTime() <= now ? { count: 1, resetAt: v.resetAt } : { count: cur.count + 1, resetAt: cur.resetAt };
            buckets.set(v.bucketKey, next);
            return [{ bucketKey: v.bucketKey, count: next.count, resetAt: next.resetAt }];
          },
        }),
      }),
    }),
  });
  setDeliveryFeedCachedForTest(async () => ({ ...stub, as_of: new Date().toISOString() }));
  try {
    const { GET } = await import("@/app/api/v1/delivery/sellers.json/route");
    const { NextRequest } = await import("next/server");
    const ip = "203.0.113.200";
    const a = await GET(new NextRequest("http://localhost:3000/api/v1/delivery/sellers.json", { headers: { "x-real-ip": ip } }));
    const b = await GET(
      new NextRequest("http://localhost:3000/api/v1/delivery/sellers.json?window_days=30", { headers: { "x-real-ip": ip } }),
    );
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    const ja = JSON.parse(await a.text()) as Record<string, unknown>;
    const jb = JSON.parse(await b.text()) as Record<string, unknown>;
    delete ja.as_of;
    delete jb.as_of;
    assert.equal(Buffer.byteLength(JSON.stringify(ja)), Buffer.byteLength(JSON.stringify(jb)));
    assert.deepEqual(ja, jb);
  } finally {
    setDeliveryFeedCachedForTest(null);
    __setDbForTests(null);
  }
});