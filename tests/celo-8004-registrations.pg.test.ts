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
import {
  CELO_8004_REGISTRATION_SOURCE,
  filterCelo8004AlreadyListed,
} from "@/lib/observatory/celo-8004-registrations";
import { parseCatalogItem } from "@/lib/observatory/catalog-source";
import { notAutoL1PurchaseSourceSql, notSellerRetestRequestSourceSql, SELLER_RETEST_REQUEST_SOURCE } from "@/lib/observatory/seller-retest-requests";
import { EVM_LANE_ENDPOINT_SOURCE } from "@/lib/observatory/evm-lane-ingest";
import { needsRuleChangeReprobeSql } from "@/lib/observatory/l0-rule-change";

const TEST_DB = process.env.TEST_DATABASE_URL;

const rowsOf = (raw: unknown) =>
  (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];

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
    const ids = new Set<string>();
    for (const daily of [true, false]) {
      for (const q of [b.targetsSql(daily, celoLane), b.targetsSql(daily, undefined, undefined, undefined, b.primaryExtra), b.targetsSql(daily)]) {
        for (const r of rowsOf(await db.execute(q)) as { id: string }[]) ids.add(String(r.id));
      }
    }
    return [...ids].sort();
  }

  test("L0 の実行（runL0ProbeBatch）は celo_8004 の行を叩き、依頼レーンの行は叩かない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases CASCADE`);
    for (const [host, source] of [
      ["celo-8004-l0.example", CELO_8004_REGISTRATION_SOURCE],
      ["cdp-l0.example", "cdp_bazaar"],
      ["request-l0.example", SELLER_RETEST_REQUEST_SOURCE],
    ] as const) {
      await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset, raw_accepts, status, last_seen_at, first_seen_at)
        VALUES (${`${host}/v1/a`}, ${`https://${host}/v1/a`}, ${source}, 'GET', 'eip155:42220', ${payTo}, '5000', ${CELO_USDC}, ${accepts}::jsonb, 'active', now(), now() - interval '20 days')
      `);
    }
    const hosts = new Set<string>();
    await runL0ProbeBatch({
      tier: "all",
      skipPriority: true,
      fetchImpl: async (u) => {
        hosts.add(new URL(u).hostname);
        return new Response(JSON.stringify({ x402Version: 2, accepts: JSON.parse(accepts) }), { status: 402, headers: { "content-type": "application/json" } });
      },
    });
    assert.deepEqual([...hosts].sort(), ["cdp-l0.example", "celo-8004-l0.example"]);
  });

  test("celo_8004 の行は L1 に入らず L0 集計・coverage・rule-change と公開掲載数に入る", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { getObservatoryStats } = await import("@/lib/observatory/reader");
    const { selectRuleChangeTargets } = await import("@/lib/observatory/l0-rule-change-reprobe");
    const { l0ProbeTierWhere } = await import("@/lib/observatory/coverage");
    const db = getDb()!;

    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases CASCADE`);

    const urlCelo = "https://celo-8004-test.example/v1/a";
    const urlCdp = "https://cdp-control.example/v1/a";
    const keyCelo = "celo-8004-test.example/v1/a";
    const keyCdp = "cdp-control.example/v1/a";

    await db.execute(sql`
      INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset, raw_accepts, status, last_seen_at, first_seen_at)
      VALUES
        (${keyCelo}, ${urlCelo}, ${CELO_8004_REGISTRATION_SOURCE}, 'GET', 'eip155:42220', ${payTo}, '5000', ${CELO_USDC}, ${accepts}::jsonb, 'active', now(), now() - interval '20 days'),
        (${keyCdp}, ${urlCdp}, 'cdp_bazaar', 'GET', 'eip155:42220', ${payTo}, '5000', ${CELO_USDC}, ${accepts}::jsonb, 'active', now(), now() - interval '20 days')
    `);
    await db.execute(sql`INSERT INTO x402_l0_probes (endpoint_id, method, verdict) SELECT id, method, 'pass' FROM x402_endpoints`);
    const eps = rowsOf(await db.execute(sql`SELECT id::text AS id, resource_url, source FROM x402_endpoints ORDER BY source`)) as {
      id: string;
      source: string;
    }[];
    const idCelo = eps.find((r) => r.source === CELO_8004_REGISTRATION_SOURCE)!.id;
    const idCdp = eps.find((r) => r.source === "cdp_bazaar")!.id;

    const picked = await l1Ids();
    assert.ok(!picked.includes(idCelo), "celo_8004_registration must not be an L1 candidate");
    assert.ok(picked.includes(idCdp), "control cdp_bazaar row must remain selectable");

    const l0Hit = rowsOf(
      await db.execute(sql`
      SELECT count(*)::int AS n FROM x402_endpoints e
      WHERE e.source = ${CELO_8004_REGISTRATION_SOURCE} AND ${notSellerRetestRequestSourceSql()}
    `),
    ) as { n: number }[];
    assert.equal(Number(l0Hit[0]?.n ?? 0), 1);

    const l1Hit = rowsOf(
      await db.execute(sql`
      SELECT count(*)::int AS n FROM x402_endpoints e
      WHERE e.source = ${CELO_8004_REGISTRATION_SOURCE} AND ${notAutoL1PurchaseSourceSql()}
    `),
    ) as { n: number }[];
    assert.equal(Number(l1Hit[0]?.n ?? 0), 0);


    const c1Hit = rowsOf(
      await db.execute(sql`
      SELECT id::text AS id FROM x402_endpoints e
      WHERE ${l0ProbeTierWhere("c1", false)}
    `),
    ) as { id: string }[];
    assert.ok(c1Hit.some((r) => r.id === idCelo));

    await db.execute(sql`DELETE FROM x402_l0_probes WHERE endpoint_id = ${idCelo}::uuid`);
    await db.execute(sql`UPDATE x402_endpoints SET method = 'POST' WHERE id = ${idCelo}::uuid`);
    const meta = JSON.stringify({ status: 400, bodyHead: '{"error":"missing field"}' });
    for (const hoursAgo of [30, 50]) {
      await db.execute(sql`
        INSERT INTO x402_l0_probes (endpoint_id, probed_at, method, verdict, http_status, fail_reason, raw_response_meta)
        VALUES (${idCelo}::uuid, now() - make_interval(hours => ${hoursAgo}), 'POST', 'fail', 400, 'no_402', ${meta}::jsonb)
      `);
    }
    const ruleHit = rowsOf(
      await db.execute(sql`
      SELECT id::text AS id FROM x402_endpoints e
      WHERE e.status = 'active' AND ${notSellerRetestRequestSourceSql()} AND ${needsRuleChangeReprobeSql("e")}
    `),
    ) as { id: string }[];
    assert.ok(ruleHit.some((r) => r.id === idCelo));
    const ruleTargets = await selectRuleChangeTargets(20);
    assert.ok(ruleTargets.some((t) => t.id === idCelo));

    const stats = await getObservatoryStats();
    assert.equal(stats.activeEndpoints, 2);
    assert.equal(stats.totalEndpoints, 2);
  });

  test("filterCelo8004AlreadyListed: 依頼行だけのキーは残し cdp_bazaar のキーは status を問わず落とす", async () => {
    const { getDb } = await import("@/lib/db/client");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints CASCADE`);

    const keyRetest = "a-identity.xyz/api/celo/tools/risk_check";
    const keyCdp = "blocked-by-cdp.example/r";
    const urlRetest = `https://${keyRetest}`;
    const urlCdp = `https://${keyCdp}`;
    await db.execute(sql`
      INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset, raw_accepts, status)
      VALUES
        (${keyRetest}, ${urlRetest}, ${SELLER_RETEST_REQUEST_SOURCE}, 'POST', 'eip155:42220', ${payTo}, '5000', ${CELO_USDC}, ${accepts}::jsonb, 'active'),
        (${keyCdp}, ${urlCdp}, 'cdp_bazaar', 'GET', 'eip155:42220', ${payTo}, '5000', ${CELO_USDC}, ${accepts}::jsonb, 'delisted')
    `);

    const candidate = parseCatalogItem({
      resource: urlRetest,
      accepts: [{ scheme: "exact", network: "eip155:42220", amount: "10000", asset: CELO_USDC, payTo, maxTimeoutSeconds: 300 }],
    });
    const blockedCandidate = parseCatalogItem({
      resource: urlCdp,
      accepts: [{ scheme: "exact", network: "eip155:42220", amount: "10000", asset: CELO_USDC, payTo, maxTimeoutSeconds: 300 }],
    });

    const kept = await filterCelo8004AlreadyListed([candidate, blockedCandidate]);
    assert.equal(kept.length, 1);
    assert.equal(kept[0]?.resourceKey, keyRetest);

    const laneKey = "lane-copy.example/r";
    const laneUrl = "https://lane-copy.example/r";
    await db.execute(sql`
      INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset, raw_accepts, status)
      VALUES (${laneKey}, ${laneUrl}, ${EVM_LANE_ENDPOINT_SOURCE}, 'GET', 'eip155:42220', ${payTo}, '5000', ${CELO_USDC}, ${accepts}::jsonb, 'active')
    `);
    const laneCandidate = parseCatalogItem({
      resource: laneUrl,
      accepts: [{ scheme: "exact", network: "eip155:42220", amount: "10000", asset: CELO_USDC, payTo, maxTimeoutSeconds: 300 }],
    });
    const keptLane = await filterCelo8004AlreadyListed([laneCandidate]);
    assert.equal(keptLane.length, 1);
    assert.equal(keptLane[0]?.resourceKey, laneKey);
  });

  test("syncCelo8004Registrations: 1 行が 404 でも成功行は更新され他 source と失敗行の status は変わらない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { syncCelo8004Registrations } = await import("@/lib/observatory/celo-8004-registrations");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events CASCADE`);

    const keyOk = "celo-sync-ok.example/r";
    const key404 = "celo-sync-miss.example/r";
    const keyCdp = "cdp-unchanged.example/r";
    const urlOk = `https://${keyOk}`;
    const url404 = `https://${key404}`;
    const urlCdp = `https://${keyCdp}`;

    await db.execute(sql`
      INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset, raw_accepts, status, last_seen_at)
      VALUES
        (${keyOk}, ${urlOk}, ${CELO_8004_REGISTRATION_SOURCE}, 'POST', 'eip155:42220', ${payTo}, '1000', ${CELO_USDC}, ${accepts}::jsonb, 'active', now()),
        (${key404}, ${url404}, ${CELO_8004_REGISTRATION_SOURCE}, 'GET', 'eip155:42220', ${payTo}, '1000', ${CELO_USDC}, ${accepts}::jsonb, 'active', now()),
        (${keyCdp}, ${urlCdp}, 'cdp_bazaar', 'GET', 'eip155:42220', ${payTo}, '1000', ${CELO_USDC}, ${accepts}::jsonb, 'active', now())
    `);
    await db.execute(sql`
      INSERT INTO x402_catalog_snapshots (snapshot_date, source, total_count, fetched_count, complete, resource_keys)
      VALUES ('2026-12-23', ${CELO_8004_REGISTRATION_SOURCE}, 2, 2, true, ${JSON.stringify([keyOk, key404])}::jsonb)
    `);

    const pay402 = (url: string, amount: string) =>
      new Response("{}", {
        status: 402,
        headers: {
          "payment-required": Buffer.from(
            JSON.stringify({
              x402Version: 2,
              resource: url,
              accepts: [{ scheme: "exact", network: "eip155:42220", amount, asset: CELO_USDC, payTo, maxTimeoutSeconds: 300 }],
            }),
          ).toString("base64"),
        },
      });

    await syncCelo8004Registrations({
      today: "2026-12-24",
      rows: [
        { registrationId: 1, url: urlOk, method: "POST" },
        { registrationId: 2, url: url404, method: "GET" },
      ],
      fetchImpl: async (url) => (url.includes("miss") ? new Response("", { status: 404 }) : pay402(url, "9000")),
    });

    const after = rowsOf(
      await db.execute(sql`
      SELECT resource_key, source, status, price_amount FROM x402_endpoints ORDER BY source, resource_key
    `),
    ) as { resource_key: string; source: string; status: string; price_amount: string }[];

    const okRow = after.find((r) => r.resource_key === keyOk && r.source === CELO_8004_REGISTRATION_SOURCE);
    const missRow = after.find((r) => r.resource_key === key404 && r.source === CELO_8004_REGISTRATION_SOURCE);
    const cdpRow = after.find((r) => r.resource_key === keyCdp);
    assert.equal(okRow?.price_amount, "9000");
    assert.equal(okRow?.status, "active");
    assert.equal(missRow?.price_amount, "1000");
    assert.equal(missRow?.status, "active");
    assert.equal(cdpRow?.price_amount, "1000");
    assert.equal(cdpRow?.status, "active");
  });
}