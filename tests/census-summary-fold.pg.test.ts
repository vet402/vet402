// ============================================================
// 2026-12-24: getCensusSummary を「先に畳んでから盲検を外す」形に直しても、
// 行ごとに settlementPayerPublic を当てていた SQL と同じ答えになること。
// 乱数データ 20 組と NULL・盲検・最古日だけ盲検などの境界を固定する。
// 速さは本番の読み取りで測る（ここでは比べない）。行ごとの判定へ戻ることは census-summary-blind-after-group.test.ts が止める。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import type { CensusWindow } from "@/lib/settlements/census";

const TEST_DB = process.env.TEST_DATABASE_URL;

type AggRow = Record<string, number | string | null>;

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rnd: () => number, xs: readonly T[]): T {
  return xs[Math.floor(rnd() * xs.length)]!;
}

type PgDb = NonNullable<Awaited<ReturnType<typeof import("@/lib/db/client").getDb>>>;

async function legacyUnionAgg(
  db: PgDb,
  chain: string | null,
  days: number,
  daily: boolean,
): Promise<AggRow> {
  const { sql } = await import("drizzle-orm");
  const { settlementPayerPublic } = await import("@/lib/observatory/blind");
  const { SETTLEMENT_DAY, UTC_TODAY } = await import("@/lib/settlements/rollup");
  const { rowsOf } = await import("@/lib/settlements/upsert");
  const chainRaw = chain ? sql`AND chain = ${chain}` : sql``;
  const q = sql`
      WITH u AS (
        SELECT payer_id, payee_id, endpoint_id, wash_flag, source, attribution, 1::bigint AS n
        FROM settlements
        WHERE ${SETTLEMENT_DAY} > ${UTC_TODAY} - ${days}::int ${chainRaw}
          AND ${sql.raw(settlementPayerPublic("payer_id"))}
        ${
          daily
            ? sql`UNION ALL
        SELECT payer_id, payee_id, endpoint_id, wash_flag, source, attribution, n::bigint
        FROM settlement_daily
        WHERE day > ${UTC_TODAY} - ${days}::int ${chainRaw}
          AND ${sql.raw(settlementPayerPublic("payer_id"))}`
            : sql``
        }
      )
      SELECT
        coalesce(sum(n), 0)::int AS raw,
        coalesce(sum(n) FILTER (WHERE wash_flag = 'none'), 0)::int AS real,
        coalesce(sum(n) FILTER (WHERE wash_flag = 'self_deal'), 0)::int AS self_deal,
        coalesce(sum(n) FILTER (WHERE wash_flag = 'circular'), 0)::int AS circular,
        coalesce(sum(n) FILTER (WHERE wash_flag = 'test'), 0)::int AS test,
        coalesce(sum(n) FILTER (WHERE wash_flag = 'measurement'), 0)::int AS measurement,
        coalesce(sum(n) FILTER (WHERE attribution = 'confirmed'), 0)::int AS confirmed,
        coalesce(sum(n) FILTER (WHERE attribution = 'probable'), 0)::int AS probable,
        coalesce(sum(n) FILTER (WHERE attribution = 'unmatched'), 0)::int AS unmatched,
        count(DISTINCT payer_id)::int AS payers_raw,
        count(DISTINCT payer_id) FILTER (WHERE wash_flag = 'none')::int AS payers_real,
        count(DISTINCT payee_id) FILTER (WHERE wash_flag = 'none')::int AS payees_real,
        count(DISTINCT endpoint_id) FILTER (WHERE wash_flag = 'none' AND endpoint_id IS NOT NULL)::int AS endpoints_real,
        coalesce(sum(n) FILTER (WHERE source = 'l1_purchase'), 0)::int AS src_l1,
        coalesce(sum(n) FILTER (WHERE source = 'payments_api'), 0)::int AS src_api,
        coalesce(sum(n) FILTER (WHERE source = 'chain_index'), 0)::int AS src_chain
      FROM u
    `;
  return rowsOf<AggRow>(await db.execute(q))[0] ?? {};
}

async function legacyOldestByChain(
  db: PgDb,
  chain: string | null,
  daily: boolean,
): Promise<Record<string, string>> {
  const { sql } = await import("drizzle-orm");
  const { settlementPayerPublic } = await import("@/lib/observatory/blind");
  const { SETTLEMENT_DAY } = await import("@/lib/settlements/rollup");
  const { rowsOf } = await import("@/lib/settlements/upsert");
  const chainRaw = chain ? sql`AND chain = ${chain}` : sql``;
  const q = sql`
      WITH u AS (
        SELECT chain, min(${SETTLEMENT_DAY}) AS d
        FROM settlements WHERE true ${chainRaw} AND ${sql.raw(settlementPayerPublic("payer_id"))} GROUP BY chain
        ${
          daily
            ? sql`UNION ALL
        SELECT chain, min(day) AS d
        FROM settlement_daily WHERE true ${chainRaw} AND ${sql.raw(settlementPayerPublic("payer_id"))} GROUP BY chain`
            : sql``
        }
      )
      SELECT chain, min(d)::text AS oldest
      FROM u WHERE d IS NOT NULL GROUP BY chain
    `;
  const out: Record<string, string> = {};
  for (const row of rowsOf<{ chain: string; oldest: string }>(await db.execute(q))) {
    if (row.chain && row.oldest) out[row.chain] = row.oldest;
  }
  return out;
}

function aggFromSummary(s: Awaited<ReturnType<typeof import("@/lib/settlements/census").getCensusSummary>>): AggRow {
  return {
    raw: s.settlements_raw,
    real: s.settlements_real,
    self_deal: s.wash.self_deal,
    circular: s.wash.circular,
    test: s.wash.test,
    measurement: s.wash.measurement,
    confirmed: s.attribution.confirmed,
    probable: s.attribution.probable,
    unmatched: s.attribution.unmatched,
    payers_raw: s.unique_payers_raw,
    payers_real: s.unique_payers_real,
    payees_real: s.unique_payees_real,
    endpoints_real: s.endpoints_with_real_settlement,
    src_l1: s.by_source.l1_purchase,
    src_api: s.by_source.payments_api,
    src_chain: s.by_source.chain_index,
  };
}

const AGG_KEYS = [
  "raw",
  "real",
  "self_deal",
  "circular",
  "test",
  "measurement",
  "confirmed",
  "probable",
  "unmatched",
  "payers_raw",
  "payers_real",
  "payees_real",
  "endpoints_real",
  "src_l1",
  "src_api",
  "src_chain",
] as const;

if (!TEST_DB) {
  test("census fold parity (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  async function compareSummary(
    chain: string | null,
    window: CensusWindow,
    label: string,
  ): Promise<void> {
    const { getCensusSummary } = await import("@/lib/settlements/census");
    const { getDb } = await import("@/lib/db/client");
    const db = getDb()!;
    const days = window === "7d" ? 7 : 30;
    const s = await getCensusSummary(chain, window);
    const legacy = await legacyUnionAgg(db, chain, days, true);
    const fromApi = aggFromSummary(s);
    for (const k of AGG_KEYS) {
      assert.equal(fromApi[k], legacy[k], `${label}: ${k}`);
    }
    const legacySince = await legacyOldestByChain(db, chain, true);
    assert.deepEqual(s.indexed_since.byChain, legacySince, `${label}: indexed_since.byChain`);
  }

  test("census fold: 境界（NULL・盲検 1 行・最古だけ盲検）と乱数 20 組", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const CHAIN = "eip155:8453";
    const CHAIN2 = "eip155:42220";
    const BLIND_ONLY = "eip155:137";
    const EDGE_CHAIN = "eip155:42161";
    const ep = "00000000-0000-4000-8000-00000000cf01";
    const payee = `${CHAIN}:0xpayee00000000000000000000000000000001`;
    const blindWallet = "0x00000000000000000000000000000000000b11Nd";
    const blindCaip = `${CHAIN}:${blindWallet.toLowerCase()}`;

    await t.test("NULL payer_id / payee_id / endpoint_id・盲検 1 行・最古が盲検だけ", async () => {
      await db.execute(sql`TRUNCATE settlements, settlement_daily`);
      await db.execute(sql`TRUNCATE x402_l1_purchases, x402_endpoints CASCADE`);
      const { rowsOf } = await import("@/lib/settlements/upsert");
      const [blindEp] = rowsOf<{ id: string }>(await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, method, network)
        VALUES ('cf-blind', 'https://cf.example/x', 'GET', 'eip155:8453') RETURNING id::text AS id
      `));
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, status, attempted_at, payer, blind_until)
        VALUES (${blindEp.id}::uuid, 'settled', now(), ${blindWallet}, now() + interval '7 days')
      `);
      const payerA = `${CHAIN}:0xa01`;
      const payerC2 = `${CHAIN2}:0xa02`;
      const payeeC2 = `${CHAIN2}:0xp`;
      const at = (ago: number) =>
        sql`(((now() AT TIME ZONE 'UTC')::date - ${ago}::int)::timestamp + interval '6 hours') AT TIME ZONE 'UTC'`;
      await db.execute(sql`
        INSERT INTO settlements (chain, tx_hash, purchase_id, payer_id, payee_id, endpoint_id, block_time, attribution, wash_flag, source)
        VALUES
          (${CHAIN}, '0xcf1', 'cf:1', NULL, NULL, NULL, ${at(1)}, 'unmatched', 'none', 'chain_index'),
          (${CHAIN}, '0xcf2', 'cf:2', ${blindCaip}, ${payee}, ${ep}::uuid, ${at(1)}, 'unmatched', 'none', 'chain_index'),
          (${CHAIN}, '0xcf5', 'cf:5', ${blindCaip}, ${payee}, ${ep}::uuid, ${at(40)}, 'unmatched', 'none', 'chain_index'),
          (${BLIND_ONLY}, '0xcf6', 'cf:6', ${`${BLIND_ONLY}:${blindWallet.toLowerCase()}`}, ${payee}, NULL, ${at(3)}, 'unmatched', 'none', 'chain_index'),
          (${CHAIN}, '0xcf3', 'cf:3', ${payerA}, ${payee}, NULL, ${at(2)}, 'confirmed', 'none', 'l1_purchase'),
          (${CHAIN2}, '0xcf4', 'cf:4', ${payerC2}, ${payeeC2}, ${ep}::uuid, ${at(50)}, 'probable', 'test', 'payments_api')
      `);
      // block_time が無い行は observed_at の日。UTC の日付の境（23:30 と翌 00:30）も同じ買い手で跨ぐ。
      await db.execute(sql`
        INSERT INTO settlements (chain, tx_hash, purchase_id, payer_id, payee_id, block_time, observed_at, attribution, wash_flag, source)
        VALUES
          (${EDGE_CHAIN}, '0xcf7', 'cf:7', ${payerA}, ${payee}, NULL, '2026-11-20T23:30:00Z', 'unmatched', 'none', 'chain_index'),
          (${EDGE_CHAIN}, '0xcf8', 'cf:8', ${payerA}, ${payee}, '2026-11-21T00:30:00Z', '2026-11-25T00:00:00Z', 'unmatched', 'none', 'chain_index')
      `);
      const { getCensusSummary } = await import("@/lib/settlements/census");
      const byChain = (await getCensusSummary(null, "7d")).indexed_since.byChain;
      const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
      assert.equal(byChain[CHAIN], twoDaysAgo, "盲検の 40 日前の行は最古の日に出ない");
      assert.equal(BLIND_ONLY in byChain, false, "盲検の行だけのチェーンは出ない");
      assert.equal(byChain[EDGE_CHAIN], "2026-11-20", "observed_at の UTC の日");
      await compareSummary(null, "7d", "edge-null-blind");
      await compareSummary(CHAIN, "30d", "edge-chain");
    });

    const WASH = ["none", "self_deal", "circular", "test", "measurement"] as const;
    const SOURCE = ["l1_purchase", "payments_api", "chain_index"] as const;
    const ATTR = ["confirmed", "probable", "unmatched"] as const;

    for (let seed = 0; seed < 20; seed++) {
      await t.test(`乱数 seed=${seed}`, async () => {
        await db.execute(sql`TRUNCATE settlements, settlement_daily`);
        await db.execute(sql`TRUNCATE x402_l1_purchases, x402_endpoints CASCADE`);
        const rnd = mulberry32(10_000 + seed);
        const nRows = 200 + Math.floor(rnd() * 300);
        const blindCount = Math.floor(rnd() * 3);
        if (blindCount > 0) {
          const { rowsOf } = await import("@/lib/settlements/upsert");
          const [blindEp] = rowsOf<{ id: string }>(await db.execute(sql`
            INSERT INTO x402_endpoints (resource_key, resource_url, method, network)
            VALUES (${`cf-rnd-${seed}`}, ${`https://cf-rnd-${seed}.example/x`}, 'GET', 'eip155:8453') RETURNING id::text AS id
          `));
          for (let b = 0; b < blindCount; b++) {
            const payer = `0x${seed.toString(16)}blind${b.toString(16).padStart(8, "0")}`;
            await db.execute(sql`
              INSERT INTO x402_l1_purchases (endpoint_id, status, attempted_at, payer, blind_until)
              VALUES (${blindEp.id}::uuid, 'settled', now(), ${payer}, now() + interval '7 days')
            `);
          }
        }
        // 同じ買い手の行が何度も出る（畳みが効く）。盲検の財布の行も混ぜる。
        const payerAt = (chain: string, r: () => number): string => {
          if (blindCount > 0 && r() < 0.15) {
            const b = Math.floor(r() * blindCount);
            return `${chain}:0x${seed.toString(16)}blind${b.toString(16).padStart(8, "0")}`;
          }
          return `${chain}:0xp${Math.floor(r() * 12).toString(16)}`;
        };
        let k = 0;
        const chunk: Parameters<typeof sql.join>[0] = [];
        const flushChunk = async () => {
          if (chunk.length === 0) return;
          await db.execute(
            sql`INSERT INTO settlements (chain, tx_hash, purchase_id, payer_id, payee_id, endpoint_id, block_time, attribution, wash_flag, source) VALUES ${sql.join(chunk, sql`, `)}`,
          );
          chunk.length = 0;
        };
        for (let i = 0; i < nRows; i++) {
          k++;
          const chain = pick(rnd, [CHAIN, CHAIN2]);
          const daysAgo = Math.floor(rnd() * 28);
          const useNulls = rnd() < 0.08;
          const payerId = useNulls && rnd() < 0.33 ? null : payerAt(chain, rnd);
          const payeeId = useNulls && rnd() < 0.5 ? null : `${chain}:0xpay${(i % 40).toString(16)}`;
          const endpointId = useNulls && rnd() < 0.5 ? null : ep;
          const wash = pick(rnd, WASH);
          const source = pick(rnd, SOURCE);
          const attr = pick(rnd, ATTR);
          const tx = `0x${k.toString(16).padStart(64, "0")}`;
          chunk.push(sql`
            (${chain}, ${tx}, ${`${chain}:${tx}`}, ${payerId}, ${payeeId},
             ${endpointId ? sql`${endpointId}::uuid` : sql`NULL`},
             (((now() AT TIME ZONE 'UTC')::date - ${daysAgo}::int)::timestamp + interval '1 hour') AT TIME ZONE 'UTC',
             ${attr}, ${wash}, ${source})
          `);
          if (chunk.length >= 40) await flushChunk();
        }
        await flushChunk();
        const dailyN = 5 + Math.floor(rnd() * 20);
        for (let d = 0; d < dailyN; d++) {
          k++;
          const chain = pick(rnd, [CHAIN, CHAIN2]);
          const daysAgo = 3 + Math.floor(rnd() * 25);
          const payerId = payerAt(chain, rnd);
          await db.execute(sql`
            INSERT INTO settlement_daily (day, chain, payee_id, payer_id, endpoint_id, wash_flag, source, attribution, n, amount_sum)
            VALUES (((now() AT TIME ZONE 'UTC')::date - ${daysAgo}::int), ${chain}, ${payee}, ${payerId}, ${ep}::uuid,
                    ${pick(rnd, WASH)}, ${pick(rnd, SOURCE)}, ${pick(rnd, ATTR)}, ${1 + Math.floor(rnd() * 8)}, 0)
          `);
        }
        const window = pick(rnd, ["7d", "30d"] as const);
        const chainFilter = rnd() < 0.4 ? CHAIN : null;
        await compareSummary(chainFilter, window, `seed-${seed}`);
      });
    }

    await db.execute(sql`TRUNCATE settlements, settlement_daily`);
  });
}
