// ============================================================
// L1 の動的な優先（2026-12-09・l1-priority.ts）を DB で確かめる。
//
// A. 候補 SQL（l1TargetsSqlBuilders の主候補）で、payers ≥ 100 の実績ある売り手の出品は 2 日前に買っていても
//    また選ばれ（窓 1 日）、is_priority が true。実績のない売り手・高い出品・閾値未満・上位 N 本の外は 6 日の窓のまま。
//    固定ホスト（payers 0 の tavily 型）も 1 日の窓のまま。
// B. SQL（dynamicPriorityIdsSql・isPrioritySql）と JS（selectDynamicPriorityIds・isPriorityResourceKey）が、
//    同じ表から同じ id を同じ順に返す（決まった種の乱数の表）。
// C. 公開の読み手（publicOnly）は盲検中の行を実績に数えない。
//
// Run: TEST_DATABASE_URL=postgres://localhost/l1dyn_x \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/l1-dynamic-priority.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("l1 dynamic priority (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("L1 dynamic priority", async (t) => {
    const { l1TargetsSqlBuilders, sweepWindowDaysFor, PRIORITY_SWEEP_WINDOW_DAYS } = await import("@/lib/observatory/l1-runner");
    const {
      dynamicPriorityIdsSql,
      isPrioritySql,
      isPriorityResourceKey,
      selectDynamicPriorityIds,
      DYNAMIC_PRIORITY_TOP_N,
    } = await import("@/lib/observatory/l1-priority");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    t.after(async () => {
      const c = db as unknown as { $client?: { end?: () => Promise<void> } };
      await c.$client?.end?.();
    });

    const BASE = "eip155:8453";
    const rows = (raw: unknown) => (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
    const reset = async () => db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, settlements, settlement_daily, decision_lookup_callers`);

    const insertEp = async (o: {
      key: string;
      payers: number | null;
      payTo?: string | null;
      price?: string | null;
      asset?: string | null;
      url?: string;
      status?: string;
    }) => {
      const payTo = o.payTo === undefined ? "0x" + Buffer.from(o.key).toString("hex").slice(0, 40).padEnd(40, "c") : o.payTo;
      const accepts = [{ scheme: "exact", network: BASE, asset: BASE_USDC, payTo: payTo ?? "0x1", amount: o.price ?? "1000" }];
      const raw = await db.execute(sql`
        WITH ins AS (
          INSERT INTO x402_endpoints (resource_key, resource_url, method, network, pay_to, price_amount, price_asset, raw_accepts, status, source,
                                      quality_payers_30d, quality_calls_30d, first_seen_at)
          VALUES (${o.key}, ${o.url ?? "https://" + o.key}, 'GET', ${BASE}, ${payTo}, ${o.price === undefined ? "1000" : o.price}, ${o.asset === undefined ? BASE_USDC : o.asset},
                  ${JSON.stringify(accepts)}::jsonb, ${o.status ?? "active"}, 'cdp_bazaar', ${o.payers}, 3, '2026-09-01T00:00:00Z')
          RETURNING id
        ), probe AS (
          INSERT INTO x402_l0_probes (endpoint_id, method, verdict) SELECT id, 'GET', 'pass' FROM ins
        )
        SELECT id FROM ins`);
      return String(rows(raw)[0].id);
    };
    const buy = async (
      endpointId: string,
      o: { status: string; http?: number | null; ageDays: number; payTo?: string | null; nonEmpty?: boolean | null; blindDays?: number },
    ) =>
      db.execute(sql`INSERT INTO x402_l1_purchases (endpoint_id, network, status, attempted_at, http_status_paid, payload_non_empty, pay_to, blind_until)
        VALUES (${endpointId}, ${BASE}, ${o.status}, now() - make_interval(days => ${o.ageDays}), ${o.http ?? null}, ${o.nonEmpty ?? null},
                ${o.payTo ?? null}, ${o.blindDays === undefined ? null : sql`now() + make_interval(days => ${o.blindDays})`})`);

    const sqlDynamicIds = async (publicOnly = false) =>
      rows(await db.execute(sql`SELECT id::text AS id FROM (${dynamicPriorityIdsSql({ publicOnly })}) d`)).map((r) => String(r.id));

    await t.test("A: 候補 SQL で動的な優先は 1 日の窓・is_priority。外れる物は 6 日の窓のまま", async () => {
      await reset();
      // 実績のある売り手 12 人（ホスト単位の実績: 同じホストの別の出品で 40 日前に届いた行）
      const dyn: string[] = [];
      for (let i = 0; i < 12; i++) {
        const proof = await insertEp({ key: `seller${i}.example/proof`, payers: 1 });
        await buy(proof, { status: "settled", http: 200, ageDays: 40, nonEmpty: true });
        const id = await insertEp({ key: `seller${i}.example/q`, payers: 2000 - i * 100 });
        await buy(id, { status: "settle_failed", ageDays: 2 }); // 2 日前に買った（6 日の窓の内・1 日の窓の外）
        dyn.push(id);
      }
      const unproven = await insertEp({ key: "keyring.example/api/send-token", payers: 10057 });
      await buy(unproven, { status: "settle_failed", ageDays: 2 });
      const pricedProof = await insertEp({ key: "pricey.example/proof", payers: 1 });
      await buy(pricedProof, { status: "settled", http: 200, ageDays: 40, nonEmpty: true });
      const priced = await insertEp({ key: "pricey.example/a", payers: 9000, price: "50001" });
      await buy(priced, { status: "settle_failed", ageDays: 2 });
      const eth = await insertEp({ key: "pricey.example/eth", payers: 9500, price: "1000", asset: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" });
      await buy(eth, { status: "settle_failed", ageDays: 2 });
      const tavily = await insertEp({ key: "x402.tavily.com/search", payers: 0 });
      await buy(tavily, { status: "settled", http: 200, ageDays: 2, nonEmpty: true });
      await db.execute(sql`ANALYZE`);

      const q = l1TargetsSqlBuilders({ limit: 1000, laneExclusions: [], firstPurchasesSelectable: true, censusFirstSelectable: true }).targetsSql(true);
      const got = rows(await db.execute(q));
      const ids = new Set(got.map((r) => String(r.id)));
      const top = dyn.slice(0, DYNAMIC_PRIORITY_TOP_N);
      for (const id of top) {
        assert.ok(ids.has(id), `上位 ${DYNAMIC_PRIORITY_TOP_N} 本は 2 日前に買っていても選ばれる: ${id}`);
        const r = got.find((x) => String(x.id) === id)!;
        assert.equal(r.is_priority, true);
        assert.equal(sweepWindowDaysFor({ isPriority: r.is_priority === true, isMature: r.is_mature === true }), PRIORITY_SWEEP_WINDOW_DAYS);
      }
      for (const id of dyn.slice(DYNAMIC_PRIORITY_TOP_N)) assert.ok(!ids.has(id), `上位 N 本の外は 6 日の窓: ${id}`);
      assert.ok(!ids.has(unproven), "実績のない売り手は payers 10057 でも優先にならない");
      assert.ok(!ids.has(priced), "1 回 50001 単位は優先にならない");
      assert.ok(!ids.has(eth), "6 桁の USDC でない資産は優先にならない（2026-12-09 監査）");
      assert.ok(ids.has(tavily), "固定ホストは payers 0 でも 1 日の窓のまま");
      assert.equal(got.find((x) => String(x.id) === tavily)!.is_priority, true);
      assert.deepEqual(await sqlDynamicIds(), top, "SQL の動的な優先は payers の多い順の上位 N 本");
    });

    await t.test("B: SQL と JS が同じ表から同じ id を同じ順に返す（乱数の表）", async () => {
      let seed = 20261209;
      const rand = () => {
        seed |= 0;
        seed = (seed + 0x6d2b79f5) | 0;
        let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
        return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
      };
      const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
      for (let round = 0; round < 4; round++) {
        await reset();
        const hosts = ["api.exa.ai", "x402.tavily.com", "api.exa.aique.com", "Seller-A.example:8443", ...Array.from({ length: 30 }, (_, i) => `s${i}.example`)];
        const payTos = [null, "", "0x" + "Ab".repeat(20), "0x" + "ab".repeat(20), "SoLaNaBase58Addr111", ...Array.from({ length: 20 }, (_, i) => "0x" + String(i).padStart(40, "7"))];
        const ids: string[] = [];
        for (let i = 0; i < 160; i++) {
          const host = pick(hosts);
          const key = `${host}/p${i}${rand() < 0.05 ? "/:id" : ""}`;
          ids.push(
            await insertEp({
              key,
              url: `${rand() < 0.05 ? "http" : "https"}://${key}`,
              // 後半の回は閾値の境（99・100・101）と同点だけにして、境と id の同点決めを確かめる
              payers: round < 2 ? pick([null, 0, 50, 99, 100, 100, 150, 300, 1000, 10057]) : pick([null, 0, 99, 100, 100, 101]),
              payTo: pick(payTos),
              price: pick([null, "1000", "49999", "50000", "50001", "0.05", "abc", "20000"]),
              asset: pick([undefined, undefined, null, "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "0x833589FCD6EDB6E08F4C7C32D4F71B54BDA02913"]),
              status: rand() < 0.08 ? "inactive" : "active",
            }),
          );
        }
        for (let k = 0; k < 120; k++) {
          await buy(pick(ids), {
            status: pick(["settled", "settled", "settled", "settle_failed", "settle_claimed", "request_error"]),
            http: pick([null, 200, 200, 202, 204, 299, 300, 402, 500]),
            nonEmpty: pick([null, true, true, false]),
            payTo: pick(payTos),
            ageDays: pick([1, 3, 10, 40]),
          });
        }
        const epRows = rows(
          await db.execute(sql`SELECT id::text AS id, resource_key, resource_url, status, pay_to, price_amount, price_asset, quality_payers_30d,
                                      ${isPrioritySql(sql`e.id`, sql`e.resource_key`)} AS is_priority
                               FROM x402_endpoints e`),
        );
        const buyRows = rows(await db.execute(sql`SELECT endpoint_id::text AS endpoint_id, pay_to, status, http_status_paid, payload_non_empty FROM x402_l1_purchases`));
        const js = selectDynamicPriorityIds(
          epRows.map((r) => ({
            id: String(r.id),
            resourceKey: String(r.resource_key),
            resourceUrl: String(r.resource_url),
            status: String(r.status),
            payTo: (r.pay_to as string | null) ?? null,
            priceAmount: (r.price_amount as string | null) ?? null,
            priceAsset: (r.price_asset as string | null) ?? null,
            payers30d: r.quality_payers_30d === null ? null : Number(r.quality_payers_30d),
          })),
          buyRows.map((r) => ({
            endpointId: String(r.endpoint_id),
            payTo: (r.pay_to as string | null) ?? null,
            status: String(r.status),
            httpStatusPaid: r.http_status_paid === null ? null : Number(r.http_status_paid),
            payloadNonEmpty: (r.payload_non_empty as boolean | null) ?? null,
          })),
        );
        const fromSql = await sqlDynamicIds();
        assert.deepEqual(fromSql, js, `round ${round}`);
        assert.ok(fromSql.length > 0, `round ${round}: 動的な優先が 1 本以上ある表で比べる`);
        const dynSet = new Set(js);
        for (const r of epRows) {
          const expect = isPriorityResourceKey(String(r.resource_key)) || dynSet.has(String(r.id));
          assert.equal(r.is_priority, expect, `round ${round} ${r.resource_key}`);
        }
      }
    });

    await t.test("C: 公開の読み手は盲検中の行を実績に数えない", async () => {
      await reset();
      const proof = await insertEp({ key: "blind.example/proof", payers: 1 });
      await buy(proof, { status: "settled", http: 200, ageDays: 1, nonEmpty: true, blindDays: 3 });
      const id = await insertEp({ key: "blind.example/q", payers: 500 });
      assert.deepEqual(await sqlDynamicIds(false), [id], "買い手は盲検の行も実績に数える");
      assert.deepEqual(await sqlDynamicIds(true), [], "公開の読み手は数えない");
    });
  });
}
