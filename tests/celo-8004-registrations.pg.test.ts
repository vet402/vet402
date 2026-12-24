// ============================================================
// celo_8004_registration — 目録への sync と L1 候補からの除外（Postgres）。
//
// Run: env -u DATABASE_URL TEST_DATABASE_URL=postgres://localhost/celo1 \
//   npx tsx --test --test-force-exit --test-concurrency=2 tests/celo-8004-registrations.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { notAutoL1PurchaseSourceSql, notSellerRetestRequestSourceSql } from "@/lib/observatory/seller-retest-requests";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("celo 8004 registration (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const payTo = "0x9478B729d8FE37575fE79FDe6259e0179a839d15";
  const CELO_USDC = "0xcebA9300f2b948710d2653dD7B07f33A8B32118C";
  const accepts = JSON.stringify([
    { scheme: "exact", network: "eip155:42220", amount: "5000", asset: CELO_USDC, payTo, maxTimeoutSeconds: 300, extra: { name: "USDC", version: "2" } },
  ]);
  const l1Ctx = { limit: 100, laneExclusions: [], firstPurchasesSelectable: true, censusFirstSelectable: true };

  async function l1Ids(extra?: Record<string, unknown>): Promise<string[]> {
    const { getDb } = await import("@/lib/db/client");
    const { l1TargetsSqlBuilders } = await import("@/lib/observatory/l1-runner");
    const { CHAIN_DAILY_CAPS } = await import("@/lib/observatory/budget");
    const db = getDb()!;
    const b = l1TargetsSqlBuilders({ ...l1Ctx, ...extra } as never);
    const celoLane = { chain: "celo" as const, networkLike: CHAIN_DAILY_CAPS.celo.networkLike, limit: 100 };
    const rowsOf = (raw: unknown) => (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as { id: string }[];
    const ids = new Set<string>();
    for (const daily of [true, false]) {
      for (const q of [b.targetsSql(daily, celoLane), b.targetsSql(daily, undefined, undefined, undefined, b.primaryExtra), b.targetsSql(daily)]) {
        for (const r of rowsOf(await db.execute(q))) ids.add(String(r.id));
      }
    }
    return [...ids].sort();
  }

  test("celo_8004 の行は L1 に入らず L0 集計には入り、同形の cdp_bazaar 行は L1 に入る", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { CELO_8004_REGISTRATION_SOURCE } = await import("@/lib/observatory/celo-8004-registrations");
    const db = getDb()!;

    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases CASCADE`);

    const urlCelo = "https://celo-8004-test.example/v1/a";
    const urlCdp = "https://cdp-control.example/v1/a";
    const keyCelo = "celo-8004-test.example/v1/a";
    const keyCdp = "cdp-control.example/v1/a";

    await db.execute(sql`
      INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset, raw_accepts, status, last_seen_at)
      VALUES
        (${keyCelo}, ${urlCelo}, ${CELO_8004_REGISTRATION_SOURCE}, 'GET', 'eip155:42220', ${payTo}, '5000', ${CELO_USDC}, ${accepts}::jsonb, 'active', now()),
        (${keyCdp}, ${urlCdp}, 'cdp_bazaar', 'GET', 'eip155:42220', ${payTo}, '5000', ${CELO_USDC}, ${accepts}::jsonb, 'active', now())
    `);
    await db.execute(sql`INSERT INTO x402_l0_probes (endpoint_id, method, verdict) SELECT id, method, 'pass' FROM x402_endpoints`);

    const eps = await db.execute(sql`SELECT id::text AS id, resource_url, source FROM x402_endpoints ORDER BY source`);
    const rows = (Array.isArray(eps) ? eps : ((eps as unknown as { rows: { id: string; source: string }[] }).rows)) as {
      id: string;
      source: string;
      resource_url: string;
    }[];
    const idCelo = rows.find((r) => r.source === CELO_8004_REGISTRATION_SOURCE)!.id;
    const idCdp = rows.find((r) => r.source === "cdp_bazaar")!.id;

    const picked = await l1Ids();
    assert.ok(!picked.includes(idCelo), "celo_8004_registration must not be an L1 candidate");
    assert.ok(picked.includes(idCdp), "control cdp_bazaar row must remain selectable");

    const l0Hit = await db.execute(sql`
      SELECT count(*)::int AS n FROM x402_endpoints e
      WHERE e.source = ${CELO_8004_REGISTRATION_SOURCE} AND ${notSellerRetestRequestSourceSql()}
    `);
    const l0Rows = (Array.isArray(l0Hit) ? l0Hit : ((l0Hit as unknown as { rows?: unknown[] }).rows ?? [])) as { n: number }[];
    assert.equal(Number(l0Rows[0]?.n ?? 0), 1);

    const l1Hit = await db.execute(sql`
      SELECT count(*)::int AS n FROM x402_endpoints e
      WHERE e.source = ${CELO_8004_REGISTRATION_SOURCE} AND ${notAutoL1PurchaseSourceSql()}
    `);
    const l1Rows = (Array.isArray(l1Hit) ? l1Hit : ((l1Hit as unknown as { rows?: unknown[] }).rows ?? [])) as { n: number }[];
    assert.equal(Number(l1Rows[0]?.n ?? 0), 0);
  });
}