// 価格の参照の届いた率を、台帳の述語（observatory/delivery.ts）の件数と突き合わせる。TEST_DATABASE_URL 必須。
import { generateKeyPairSync } from "node:crypto";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("price reference delivered (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  after(async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    await getDb()!.execute(sql`TRUNCATE x402_l1_purchases, x402_endpoint_capability_tags, x402_endpoints RESTART IDENTITY CASCADE`);
  });

  test("後で届いた 202 は届いたに、まだの 202 と 4xx は分母の外に数え、台帳の件数と合う", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { rowsOf } = await import("@/lib/settlements/upsert");
    const { resetResponseSigningCacheForTests } = await import("@/lib/signing/response-signature");
    const { loadBucketAggregate } = await import("@/lib/price-reference/query");
    const { deliveredPredicate, inconclusiveSettledPredicate, settledResultUnseenPredicate } = await import("@/lib/observatory/delivery");
    process.env.VET402_RESPONSE_SIGNING_KEY = generateKeyPairSync("ed25519").privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
    resetResponseSigningCacheForTests();
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_l1_purchases, x402_endpoint_capability_tags, x402_endpoints RESTART IDENTITY CASCADE`);
    const now = new Date("2026-12-28T00:00:00.000Z");
    const done = { asyncResult: { delivered: true, hasContent: true, final: true, outcome: "delivered", fetchedAt: "2026-12-27T01:00:00.000Z" } };
    // [HTTP, 本文, 印]: 200 が 7 件、後で届いた 202 が 2 件、5xx が 2 件、まだの 202 が 3 件、答えなし 1 件、4xx が 1 件。
    const rows: [number | null, boolean, unknown][] = [
      ...Array.from({ length: 7 }, (): [number, boolean, null] => [200, true, null]),
      [202, true, done], [202, false, done], [502, false, null], [500, true, null],
      [202, true, null], [202, true, null], [202, false, null], [null, false, null], [422, true, null],
    ];
    for (const [i, [http, body, meta]] of rows.entries()) {
      const id = `00000000-0000-4000-8000-${(0x122800 + i).toString(16).padStart(12, "0")}`;
      const url = `https://p${i}.price-1228.example/v1/pdf`;
      await db.execute(sql`INSERT INTO x402_endpoints (id, resource_key, resource_url, canonical_url, method, status, source, network, first_seen_at, last_seen_at)
        VALUES (${id}::uuid, ${url}, ${url}, ${url}, 'GET', 'active', 'cdp_bazaar', 'eip155:8453', '2026-12-01T00:00:00Z', '2026-12-27T00:00:00Z')`);
      await db.execute(sql`INSERT INTO x402_endpoint_capability_tags (endpoint_id, use_bucket) VALUES (${id}::uuid, 'doc-parse')`);
      await db.execute(sql`INSERT INTO x402_l1_purchases (endpoint_id, status, network, asset, amount_units, http_status_paid, payload_non_empty, attempted_at, raw_response_meta)
        VALUES (${id}::uuid, 'settled', 'eip155:8453', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', '1000000', ${http}, ${body},
                '2026-12-27T00:00:00Z', ${meta === null ? null : JSON.stringify(meta)}::jsonb)`);
    }
    const [ledger] = rowsOf<{ delivered: number; judged: number }>(await db.execute(sql`
      SELECT count(*) FILTER (WHERE ${sql.raw(deliveredPredicate("p"))})::int AS delivered,
             (count(*) FILTER (WHERE p.status = 'settled') - count(*) FILTER (WHERE ${sql.raw(inconclusiveSettledPredicate("p"))})
               - count(*) FILTER (WHERE ${sql.raw(settledResultUnseenPredicate("p"))}))::int AS judged
      FROM x402_l1_purchases p WHERE (p.blind_until IS NULL OR p.blind_until <= now())`));
    assert.deepEqual({ ...ledger }, { delivered: 9, judged: 11 });
    const body = await loadBucketAggregate(db as never, { use_bucket: "doc-parse", network: null }, now);
    assert.equal(body?.status, "ok");
    assert.equal(body?.delivered_rate_30d, Math.round((ledger!.delivered / ledger!.judged) * 1e6) / 1e6);
  });
}
