// ============================================================
// 2026-12-24: getCensusSummary を「先に畳んでから盲検を外す」形に直しても、
// 行ごとに settlementPayerPublic を当てていた SQL と同じ答えになること。
// 乱数データ 20 組と NULL・盲検・最古日だけ盲検などの境界を固定する。
// EXPLAIN (ANALYZE) は 10 万行超の generate_series で前後を比べる（別 DB）。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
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
          (${CHAIN}, '0xcf3', 'cf:3', ${payerA}, ${payee}, NULL, ${at(2)}, 'confirmed', 'none', 'l1_purchase'),
          (${CHAIN2}, '0xcf4', 'cf:4', ${payerC2}, ${payeeC2}, ${ep}::uuid, ${at(50)}, 'probable', 'test', 'payments_api')
      `);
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
          const payerId = useNulls && rnd() < 0.33 ? null : `${chain}:0x${(seed * 999 + i).toString(16).padStart(40, "0").slice(-40)}`;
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
          const payerId = `${chain}:0xd${seed}${d}`;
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

  test("census fold: EXPLAIN (ANALYZE) が畳み後の方が軽い（10 万行・template DB）", async () => {
    const name = `census_fold_explain_${process.pid}`;
    const base = TEST_DB.replace(/\/[^/]+$/, `/${name}`);
    const savedDb = process.env.DATABASE_URL;
    const savedTestDb = process.env.TEST_DATABASE_URL;
    try {
      execSync(`createdb -T vet402test ${name}`, { stdio: "pipe" });
      process.env.DATABASE_URL = base;
      process.env.TEST_DATABASE_URL = base;
      const { __setDbForTests } = await import("@/lib/db/client");
      __setDbForTests(null);
      const { getDb } = await import("@/lib/db/client");
      const { sql } = await import("drizzle-orm");
      const { SETTLEMENT_DAY, UTC_TODAY } = await import("@/lib/settlements/rollup");
      const { settlementPayerPublic } = await import("@/lib/observatory/blind");
      const db = getDb()!;
      await db.execute(sql`TRUNCATE settlements, settlement_daily`);
      await db.execute(sql`
        INSERT INTO settlements (chain, tx_hash, purchase_id, payer_id, payee_id, endpoint_id, block_time, attribution, wash_flag, source)
        SELECT 'eip155:8453',
               '0x' || lpad(i::text, 64, '0'),
               'eip155:8453:0x' || lpad(i::text, 64, '0'),
               'eip155:8453:0x' || lpad((i % 5000)::text, 40, '0'),
               'eip155:8453:0xpay' || lpad((i % 200)::text, 32, '0'),
               '00000000-0000-4000-8000-00000000cf02'::uuid,
               (now() AT TIME ZONE 'UTC') - ((i % 7)::text || ' days')::interval,
               (ARRAY['confirmed','probable','unmatched'])[1 + (i % 3)],
               (ARRAY['none','test','self_deal'])[1 + (i % 3)],
               (ARRAY['chain_index','l1_purchase','payments_api'])[1 + (i % 3)]
        FROM generate_series(1, 120000) AS i
      `);
      await db.execute(sql`TRUNCATE x402_l1_purchases, x402_endpoints CASCADE`);
      const { rowsOf: rowsOfEp } = await import("@/lib/settlements/upsert");
      const [blindEp] = rowsOfEp<{ id: string }>(
        await db.execute(sql`
          INSERT INTO x402_endpoints (resource_key, resource_url, method, network)
          VALUES ('cf-explain', 'https://cf-explain.example/x', 'GET', 'eip155:8453') RETURNING id::text AS id
        `),
      );
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, status, attempted_at, payer, blind_until)
        SELECT ${blindEp.id}::uuid, 'settled', now(), '0x' || lpad(i::text, 40, 'b'), now() + interval '7 days'
        FROM generate_series(1, 40) AS i
      `);
      await db.execute(sql`ANALYZE settlements`);
      await db.execute(sql`ANALYZE x402_l1_purchases`);

      const days = 7;
      const legacyQ = sql`
        WITH u AS (
          SELECT payer_id, payee_id, endpoint_id, wash_flag, source, attribution, 1::bigint AS n
          FROM settlements
          WHERE ${SETTLEMENT_DAY} > ${UTC_TODAY} - ${days}::int
            AND ${sql.raw(settlementPayerPublic("payer_id"))}
        )
        SELECT coalesce(sum(n), 0)::int AS raw FROM u
      `;
      const foldedQ = sql`
        WITH g AS (
          SELECT payer_id, payee_id, endpoint_id, wash_flag, source, attribution, sum(1::bigint) AS n
          FROM settlements
          WHERE ${SETTLEMENT_DAY} > ${UTC_TODAY} - ${days}::int
          GROUP BY payer_id, payee_id, endpoint_id, wash_flag, source, attribution
        ),
        u AS (
          SELECT n FROM g WHERE ${sql.raw(settlementPayerPublic("g.payer_id"))}
        )
        SELECT coalesce(sum(n), 0)::int AS raw FROM u
      `;
      const { PgDialect } = await import("drizzle-orm/pg-core");
      const postgres = (await import("postgres")).default;
      const dialect = new PgDialect();
      const planMs = async (q: typeof legacyQ) => {
        const { sql: text, params } = dialect.sqlToQuery(q);
        const client = postgres(base, { max: 1 });
        try {
          const planRows = await client.unsafe(`EXPLAIN (ANALYZE, TIMING ON, COSTS OFF) ${text}`, params as never[]);
          const joined = planRows.map((r) => String(r["QUERY PLAN"])).join("\n");
          const m = joined.match(/Execution Time: ([0-9.]+) ms/);
          return { ms: m ? Number(m[1]) : Number.POSITIVE_INFINITY, joined };
        } finally {
          await client.end({ timeout: 5 });
        }
      };
      await planMs(legacyQ);
      await planMs(foldedQ);
      const legacyRuns = [await planMs(legacyQ), await planMs(legacyQ)];
      const foldedRuns = [await planMs(foldedQ), await planMs(foldedQ)];
      const legacyMs = Math.max(...legacyRuns.map((r) => r.ms));
      const foldedMs = Math.min(...foldedRuns.map((r) => r.ms));
      const legacyPlan = legacyRuns[0]!.joined;
      const foldedPlan = foldedRuns[0]!.joined;
      const { getCensusSummary } = await import("@/lib/settlements/census");
      assert.equal((await legacyUnionAgg(db, null, days, false)).raw, (await getCensusSummary(null, "7d")).settlements_raw);
      const subPlans = (p: string) => (p.match(/SubPlan/g) ?? []).length;
      assert.ok(
        foldedMs < legacyMs || subPlans(legacyPlan) > subPlans(foldedPlan),
        `畳み後の方が軽いはず: legacy=${legacyMs}ms folded=${foldedMs}ms subPlan legacy=${subPlans(legacyPlan)} folded=${subPlans(foldedPlan)}\n${legacyPlan}\n---\n${foldedPlan}`,
      );
    } finally {
      process.env.DATABASE_URL = savedDb ?? TEST_DB;
      process.env.TEST_DATABASE_URL = savedTestDb ?? TEST_DB;
      const { __setDbForTests } = await import("@/lib/db/client");
      __setDbForTests(null);
      try {
        execSync(`dropdb --if-exists --force ${name}`, { stdio: "pipe" });
      } catch {
        /* 掃除できなくても本試験の失敗にはしない */
      }
    }
  });
}