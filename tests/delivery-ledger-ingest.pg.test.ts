// ============================================================
// vet402-solana の公開データの台帳の写し — DB を通した確かめ（Postgres）。
//   1. dry-run は何も書かない。--apply は目録に無い URL だけ写し、2 回目は 0 件（冪等）。
//   2. xona 相当（払った・HTTP 500 が別の UTC 日に複数）は decide も check_x402_seller も BLOCK、
//      not_in_catalog は false。届いた記録の URL は BLOCK にならない。
//   3. 公開の L1 総数（state の l1・byChain・lifecycle・/reliability・export.csv・delivery.csv・ホームの窓）は、
//      写した行で 1 つも動かない。
//
// Run: TEST_DATABASE_URL=postgres://localhost/<test db> npx tsx --test --test-force-exit --test-concurrency=1 \
//   tests/delivery-ledger-ingest.pg.test.ts
// ============================================================
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const RECORDS = join(__dirname, "fixtures/delivery-ledger/data/records");
const XONA = "https://api.xona-agent.com/token/pumpfun-trending";
const EARLY = "https://earlythunder.com/api/x402/v1/scores";
const WERNER = "https://werner.ddns.net/price";
const SOLANA = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";

if (!TEST_DB) {
  test("delivery ledger ingest (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("delivery ledger ingest: only not-in-catalog URLs, xona BLOCK, public totals unchanged", async (t) => {
    const schema = await import("@/lib/db/schema");
    const { getDb } = await import("@/lib/db/client");
    const { canonicalUrl, endpointHash, resourceId } = await import("@/lib/ids/canonical");
    const ing = await import("@/lib/observatory/delivery-ledger-ingest");
    const { getObservatoryStats } = await import("@/lib/observatory/reader");
    const { getPurchaseLifecycleCounts } = await import("@/lib/observatory/purchase-stage");
    const { reliabilitySql } = await import("@/lib/observatory/l1-public-aggregate");
    const { readLedgerExportRows } = await import("@/lib/observatory/ledger-export");
    const { loadDeliveryExportRows } = await import("@/lib/observatory/delivery-export");
    const { decide } = await import("@/lib/decision/decide");
    const { decisionCache } = await import("@/lib/decision/cache");
    const { resolve } = await import("@/lib/resolve/lookup");
    const { readL1Purchases } = await import("@/lib/mcp/reads");
    const { checkSeller } = await import("@/lib/mcp/tools");
    type McpDeps = import("@/lib/mcp/tools").McpDeps;
    const { CATALOG_SOURCE } = await import("@/lib/observatory/catalog-source");
    const db = getDb()!;

    // 記録を読み、試行時刻を 30 日の窓の中へずらす（判定の窓は今から 30 日。順と UTC 日の別は保つ）。
    const loaded = ing.loadLedgerRecords(RECORDS);
    const planned = ing.groupLedgerRecords({ records: loaded.records, dataDir: ing.ledgerDataDirOf(RECORDS) });
    const now = Date.now();
    let k = 0;
    for (const g of planned.groups) {
      for (const r of g.rows) {
        k++;
        const at = new Date(now - k * 26 * 3600_000); // 26 時間ずつ: 行ごとに別の UTC 日になりうる
        r.attemptedAt = at;
        r.values.settlementVerifiedAt = at;
      }
      g.rows.sort((a, b) => a.attemptedAt.getTime() - b.attemptedAt.getTime());
    }
    const allTx = planned.groups.flatMap((g) => g.rows.map((r) => r.values.txHash));

    await t.test("reset: remove earlier copies and listings of the fixture URLs", async () => {
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE network = ${SOLANA} AND tx_hash IN (${sql.join(allTx.map((x) => sql`${x}`), sql`, `)})`);
      await db.execute(sql`
        DELETE FROM x402_l1_purchases WHERE endpoint_id IN (
          SELECT id FROM x402_endpoints
          WHERE source = ${ing.DELIVERY_LEDGER_ENDPOINT_SOURCE} AND coalesce(canonical_url, resource_url) IN (${XONA}, ${EARLY}, ${WERNER})
        )
      `);
      await db.execute(sql`
        DELETE FROM x402_endpoints
        WHERE coalesce(canonical_url, resource_url) IN (${XONA}, ${EARLY}, ${WERNER})
          AND NOT EXISTS (SELECT 1 FROM x402_l1_purchases p WHERE p.endpoint_id = x402_endpoints.id)
      `);
    });

    // werner は目録にある（他の source の出品）→ 写さない。
    await db.insert(schema.x402Endpoints).values({
      resourceKey: "werner.ddns.net/price",
      resourceUrl: WERNER,
      canonicalUrl: canonicalUrl(WERNER)!.url,
      resourceId: resourceId("GET", WERNER),
      endpointHash: endpointHash(WERNER),
      source: CATALOG_SOURCE,
      method: "GET",
      network: SOLANA,
      payTo: "7Wz5yZzVXWbUvjJZQwiFmXNoZrJLFcZQbYqmyYjnYQDU",
      priceAmount: "1000",
      priceAsset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      status: "active",
      lastSeenAt: new Date(),
    });

    const reliabilityOf = async () => {
      const raw = await db.execute(sql.raw(reliabilitySql(null)));
      return (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? [])[0];
    };
    const exportCountOf = async () => {
      const raw = await db.execute(sql`
        SELECT count(*)::int AS n FROM x402_l1_purchases pu
        WHERE pu.status NOT IN ('budget_denied', 'halted', 'request_error', 'in_flight')
      `);
      return Number(((Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? [])[0] as { n: number }).n);
    };
    const statsBefore = await getObservatoryStats();
    const lifecycleBefore = await getPurchaseLifecycleCounts(db);
    const reliabilityBefore = await reliabilityOf();
    const rawCountBefore = await exportCountOf();
    const ledgerExportBefore = (await readLedgerExportRows(db, { kind: "rolling_days", days: 60 })).rows.length;
    const deliveryExportBefore = (await loadDeliveryExportRows(db, 60)).rows.length;

    await t.test("dry-run: counts targets and writes nothing", async () => {
      const dry = await ing.ingestDeliveryLedger(db, planned.groups, { apply: false });
      assert.equal(dry.targetUrls, 2, "xona and earlythunder are not in the catalog");
      assert.equal(dry.inCatalogUrls, 1, "werner is in the catalog");
      assert.equal(dry.toInsert, 7);
      assert.equal(dry.inserted, 0);
      assert.equal(await exportCountOf(), rawCountBefore, "dry-run wrote rows");
      const eps = await db.execute(sql`
        SELECT count(*)::int AS n FROM x402_endpoints
        WHERE source = ${ing.DELIVERY_LEDGER_ENDPOINT_SOURCE} AND coalesce(canonical_url, resource_url) IN (${XONA}, ${EARLY}, ${WERNER})
      `);
      assert.equal(Number(((Array.isArray(eps) ? eps : (eps as { rows?: unknown[] }).rows ?? [])[0] as { n: number }).n), 0);
    });

    await t.test("apply: inserts the 7 rows once; a second apply inserts none", async () => {
      const first = await ing.ingestDeliveryLedger(db, planned.groups, { apply: true });
      assert.equal(first.inserted, 7);
      const second = await ing.ingestDeliveryLedger(db, planned.groups, { apply: true });
      assert.equal(second.inserted, 0);
      assert.equal(second.alreadyPresent, 7);
      const werner = await db.execute(sql`
        SELECT count(*)::int AS n FROM x402_endpoints WHERE source = ${ing.DELIVERY_LEDGER_ENDPOINT_SOURCE} AND resource_key = 'werner.ddns.net/price'
      `);
      assert.equal(Number(((Array.isArray(werner) ? werner : (werner as { rows?: unknown[] }).rows ?? [])[0] as { n: number }).n), 0);
      assert.equal(await exportCountOf(), rawCountBefore + 7, "the rows are in the table");
    });

    await t.test("public totals do not move", async () => {
      const after = await getObservatoryStats();
      assert.deepEqual(
        {
          attempts: after.l1.attempts,
          settled: after.l1.settled,
          delivered: after.l1.delivered,
          settledNotDelivered: after.l1.settledNotDelivered,
          inconclusive: after.l1.inconclusive,
          endpointsAttempted: after.l1.endpointsAttempted,
          endpointsSettled: after.l1.endpointsSettled,
          endpointsDelivered: after.l1.endpointsDelivered,
          settledLateLinked: after.l1.settledLateLinked,
          byChain: after.l1.byChain,
          byFacilitator: after.l1.byFacilitator,
          lastAttemptAt: after.l1.lastAttemptAt,
          totalEndpoints: after.totalEndpoints,
          activeEndpoints: after.activeEndpoints,
        },
        {
          attempts: statsBefore.l1.attempts,
          settled: statsBefore.l1.settled,
          delivered: statsBefore.l1.delivered,
          settledNotDelivered: statsBefore.l1.settledNotDelivered,
          inconclusive: statsBefore.l1.inconclusive,
          endpointsAttempted: statsBefore.l1.endpointsAttempted,
          endpointsSettled: statsBefore.l1.endpointsSettled,
          endpointsDelivered: statsBefore.l1.endpointsDelivered,
          settledLateLinked: statsBefore.l1.settledLateLinked,
          byChain: statsBefore.l1.byChain,
          byFacilitator: statsBefore.l1.byFacilitator,
          lastAttemptAt: statsBefore.l1.lastAttemptAt,
          totalEndpoints: statsBefore.totalEndpoints,
          activeEndpoints: statsBefore.activeEndpoints,
        },
      );
      assert.deepEqual(await getPurchaseLifecycleCounts(db), lifecycleBefore);
      assert.deepEqual(await reliabilityOf(), reliabilityBefore);
      assert.equal((await readLedgerExportRows(db, { kind: "rolling_days", days: 60 })).rows.length, ledgerExportBefore, "export.csv");
      assert.equal((await loadDeliveryExportRows(db, 60)).rows.length, deliveryExportBefore, "delivery.csv");
    });

    const endpointIdOf = async (url: string) => {
      const raw = await db.execute(sql`
        SELECT id::text AS id FROM x402_endpoints WHERE source = ${ing.DELIVERY_LEDGER_ENDPOINT_SOURCE} AND canonical_url = ${url}
      `);
      const id = ((Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? [])[0] as { id?: string } | undefined)?.id;
      assert.ok(id, `ledger endpoint for ${url}`);
      return id;
    };

    await t.test("decide: xona is BLOCK (paid, not delivered, seller side); the delivered URL is not BLOCK", async () => {
      decisionCache.clear();
      const x = await decide({ role: "payer", observatoryId: await endpointIdOf(XONA), operatorBlacklist: false, callerMaterial: null, skipScore: true });
      assert.ok(x);
      assert.equal(x.recommendation, "BLOCK", JSON.stringify(x.reason_codes));
      assert.ok(x.reason_codes.includes("l1_paid_not_delivered"), JSON.stringify(x.reason_codes));
      const e = await decide({ role: "payer", observatoryId: await endpointIdOf(EARLY), operatorBlacklist: false, callerMaterial: null, skipScore: true });
      assert.ok(e);
      assert.notEqual(e.recommendation, "BLOCK", JSON.stringify(e.reason_codes));
    });

    await t.test("check_x402_seller: xona is in the record (not_in_catalog false) and BLOCK", async () => {
      decisionCache.clear();
      const deps = {
        resolve,
        decide,
        l1Purchases: (id: string) => readL1Purchases(db, id),
      } as unknown as McpDeps;
      const out = await checkSeller(deps, { url: XONA, method: "GET" });
      assert.equal(out.not_in_catalog, false);
      assert.equal(out.recommendation, "BLOCK");
      assert.ok(out.l1_purchases.length > 0);
    });
  });

  test("emit-sql: the psql file makes the same rows as --apply, and a second run adds none", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const ing = await import("@/lib/observatory/delivery-ledger-ingest");
    const postgres = (await import("postgres")).default;
    const db = getDb()!;
    const rowsOf = (raw: unknown) => (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];

    const loaded = ing.loadLedgerRecords(RECORDS);
    const planned = ing.groupLedgerRecords({ records: loaded.records, dataDir: ing.ledgerDataDirOf(RECORDS) });
    const allTx = planned.groups.flatMap((g) => g.rows.map((r) => r.values.txHash));

    const reset = async () => {
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE network = ${SOLANA} AND tx_hash IN (${sql.join(allTx.map((x) => sql`${x}`), sql`, `)})`);
      await db.execute(sql`
        DELETE FROM x402_l1_purchases WHERE endpoint_id IN (
          SELECT id FROM x402_endpoints WHERE source = ${ing.DELIVERY_LEDGER_ENDPOINT_SOURCE}
            AND coalesce(canonical_url, resource_url) IN (${XONA}, ${EARLY}, ${WERNER}))
      `);
      await db.execute(sql`
        DELETE FROM x402_endpoints WHERE source = ${ing.DELIVERY_LEDGER_ENDPOINT_SOURCE}
          AND coalesce(canonical_url, resource_url) IN (${XONA}, ${EARLY}, ${WERNER})
      `);
    };

    // 目録の鍵は psql -At -F$'\t' と同じ形にする（前の試験が werner を目録に入れてある）。
    const keysTsv = rowsOf(await db.execute(sql.raw(ing.CATALOG_KEYS_SQL)))
      .map((r) => Object.values(r).map((v) => (v === null ? "" : String(v))).join("\t"))
      .join("\n");
    const keys = ing.parseCatalogKeys(keysTsv);
    assert.ok(keys.lines > 0);
    assert.equal(ing.catalogKeysContain(keys, { method: "GET", canonicalUrl: WERNER, resourceUrl: WERNER }), true, "werner is a catalog key");

    const snapshot = async () => {
      const eps = rowsOf(
        await db.execute(sql`
          SELECT resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset, raw_accepts, status, delisted_at,
                 canonical_url, resource_id, endpoint_hash, payee_id
          FROM x402_endpoints WHERE source = ${ing.DELIVERY_LEDGER_ENDPOINT_SOURCE}
            AND coalesce(canonical_url, resource_url) IN (${XONA}, ${EARLY}, ${WERNER})
          ORDER BY resource_key
        `),
      );
      const pus = rowsOf(
        await db.execute(sql`
          SELECT e.resource_key, p.attempted_at::text AS attempted_at, p.status, p.network, p.asset, p.pay_to, p.amount_units, p.spent_units,
                 p.payer, p.tx_hash, p.auth_nonce, p.http_status_paid, p.latency_ms, p.payload_non_empty, p.content_type_match, p.l2_schema,
                 p.raw_response_meta, p.settlement_verified, p.settlement_verified_at::text AS settlement_verified_at, p.settlement_verify_reason,
                 p.raw_settlement, p.blind_until
          FROM x402_l1_purchases p JOIN x402_endpoints e ON e.id = p.endpoint_id
          WHERE e.source = ${ing.DELIVERY_LEDGER_ENDPOINT_SOURCE}
            AND coalesce(e.canonical_url, e.resource_url) IN (${XONA}, ${EARLY}, ${WERNER})
          ORDER BY p.tx_hash
        `),
      );
      return { eps, pus };
    };

    await reset();
    const applied = await ing.ingestDeliveryLedger(db, planned.groups, { apply: true, catalogKeys: keys });
    assert.equal(applied.inserted, 7);
    const viaApply = await snapshot();
    assert.equal(viaApply.eps.length, 2);
    assert.equal(viaApply.pus.length, 7);

    const emitted = ing.emitDeliveryLedgerSql(planned.groups, keys);
    assert.equal(emitted.targetUrls, 2);
    assert.equal(emitted.purchaseInserts, 7);
    const pg = postgres(TEST_DB!, { max: 1, onnotice: () => {} });
    try {
      await reset();
      await pg.unsafe(emitted.sql).simple();
      const viaSql = await snapshot();
      await t.test("same endpoint and purchase columns", () => {
        assert.deepEqual(viaSql.eps, viaApply.eps);
        assert.deepEqual(viaSql.pus, viaApply.pus);
      });
      await pg.unsafe(emitted.sql).simple();
      const again = await snapshot();
      await t.test("a second run adds no rows", () => {
        assert.equal(again.eps.length, 2);
        assert.equal(again.pus.length, 7);
      });
      // --apply の後に SQL を流しても増えない（同じ鍵）。
      await ing.ingestDeliveryLedger(db, planned.groups, { apply: true, catalogKeys: keys });
      assert.equal((await snapshot()).pus.length, 7);
      // --url の絞り込み: xona だけの SQL。
      const onlyXona = ing.groupLedgerRecords({ records: loaded.records, dataDir: ing.ledgerDataDirOf(RECORDS), onlyUrl: XONA });
      const xonaSql = ing.emitDeliveryLedgerSql(onlyXona.groups, keys);
      assert.equal(xonaSql.targetUrls, 1);
      assert.equal(xonaSql.purchaseInserts, 5);
      assert.equal(xonaSql.sql.includes(EARLY), false);
    } finally {
      await pg.end();
    }
  });
}
