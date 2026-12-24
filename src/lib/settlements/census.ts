// ============================================================
// §7.2 / §9.1 センサス要約。生値（raw）と実需（real = wash_flag 'none'）を
// 同じ問い合わせから両方返す。混ぜて一つの数字にしない。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { settlementPayerPublic } from "@/lib/observatory/blind";
import type { DemandShapeRow } from "./demand-shape";
import { RAW_RETENTION_DAYS, SETTLEMENT_DAY, UTC_TODAY, withDailyFallback } from "./rollup";
import { rowsOf } from "./upsert";

export type SettlementCounts = {
  raw: number;
  real: number;
  test: number;
  measurement: number;
  uniquePayersReal: number;
};

export type SettlementWindowData = SettlementCounts & { demandRows: DemandShapeRow[] };

export type CensusWindow = "7d" | "30d";

export type CensusSummary = {
  chain: string;
  window: CensusWindow;
  settlements_raw: number;
  settlements_real: number;
  wash: { self_deal: number; circular: number; test: number; measurement: number };
  attribution: { confirmed: number; probable: number; unmatched: number };
  unique_payers_raw: number;
  unique_payers_real: number;
  unique_payees_real: number;
  endpoints_with_real_settlement: number;
  by_source: { l1_purchase: number; payments_api: number; chain_index: number };
  /**
   * 索引がいつから存在するか。`window` は**求めた期間**であって**持っている期間**ではない。
   * 2026-09-04 の本番実測では eip155:8453 の最古の日は 2026-08-23（30d 窓のうち 13 日ぶん）、
   * solana は 2026-07-21（46 日ぶん）で、チェーンによって 46 日違った。全体の最古日だけを
   * 出すと、件数の 99.9% を占める Base が 13 日ぶんであることを隠してしまう。だから
   * チェーン別（byChain）と、全チェーンが揃う日（all_chains_since）を同じ応答に入れる。
   * 分母を売るなら、分母の期間は応答だけで確かめられなければならない。
   */
  indexed_since: {
    /** 索引に 1 件でも決済がある最古の UTC 日（YYYY-MM-DD）。1 件も無ければ null。 */
    all: string | null;
    /** チェーン別の最古の UTC 日。chain を指定した応答は 1 件だけになる。 */
    byChain: Record<string, string>;
    /** どのチェーンも索引されている最古の UTC 日（= byChain の最も新しい日）。 */
    all_chains_since: string | null;
    /** 要求された窓の日数（7 か 30）。 */
    window_requested_days: number;
    /** その窓のうち、索引が実際に持っている UTC 日数。 */
    window_covered_days: number;
    /** window_covered_days が要求どおりか。false なら件数は下限であって総数ではない。 */
    window_fully_covered: boolean;
    /** 何を数えて何を数えないか（英語・応答だけで読めるように）。 */
    note: string;
  };
  definition: string;
  disclaimer: string;
  retrievedAt: string;
};

export const CENSUS_DEFINITION =
  "settlements_raw counts every indexed x402-related settlement in the window (chain index of USDC transfers to payTo addresses declared in any accept of the catalog, plus on Solana the payTo addresses published by the PayAI facilitator's public discovery list; on Solana the index reads each payTo's USDC token account, verified POST /payments/x402 rows, and vet402's own L1 purchases). settlements_real excludes wash_flag self_deal (same EOA, same funder, or a payer and payee pair whose seller declared the payer as its own wallet, listed at https://vet402.com/observatory/methodology#seller-declared-wallets), circular (reverse transfer within 24h), test (wallets vet402 pays from), and measurement (payers on the published list at https://vet402.com/observatory/methodology#measurement-payers, services whose own page describes measurement or inspection). Both numbers are published; they are never merged. attribution: confirmed = payTo, amount and time all match a catalog envelope; probable = payTo matches, amount or time is loose; unmatched = a receipt with no resource. ERC-8004 owner identity is not yet used for self_deal clustering (disclosed limitation). The window is counted in whole UTC days. Raw rows are kept " +
  RAW_RETENTION_DAYS +
  " days; older days are held as daily (payee, payer) aggregates; counts are exact, per-transaction receipts older than " +
  RAW_RETENTION_DAYS +
  " days are not served.";

export const CENSUS_INDEXED_SINCE_NOTE =
  "indexed_since.all is the oldest UTC day this index holds for any chain and indexed_since.byChain gives that day per chain, " +
  "counted over raw settlement rows together with the daily aggregates older rows are folded into; raw rows are kept " +
  RAW_RETENTION_DAYS +
  " days and older days survive only as daily (payee, payer) counts and amount sums with no per-transaction receipts, " +
  "so any day before all_chains_since is missing every chain whose index starts later, and window_covered_days is how many " +
  "whole UTC days of the requested window, which ends today, the index holds for each listed chain, which is why counts are a floor rather " +
  "than a total whenever window_fully_covered is false.";

export const CENSUS_DISCLAIMER =
  "Scores are opinions; L0–L2 are measurement records. This is not credit assessment, KYC, sanctions screening, or certification.";

const DAY_MS = 86_400_000;

/**
 * 要求した窓のうち、索引が実際に持っている UTC 日数。純粋関数（境界は
 * tests/census-indexed-since.test.ts が固定する）。
 *
 * 窓の定義はセンサスの SQL と同じ——`day > today - days` なので
 * `today - (days - 1)` .. `today` の両端を含む days 日。最古日がその開始より
 * 古ければ要求どおり、新しければ「最古日から今日まで」の日数に縮む。
 * 読めない日付・未来の日付は 0 日に落とす（NaN や負数を日数として出さない）。
 */
export function windowCoverage(
  oldestDay: string | null,
  todayUtc: string,
  requestedDays: number,
): { window_requested_days: number; window_covered_days: number; window_fully_covered: boolean } {
  const none = { window_requested_days: requestedDays, window_covered_days: 0, window_fully_covered: false };
  if (!oldestDay) return none;
  const today = Date.parse(`${todayUtc}T00:00:00Z`);
  const oldest = Date.parse(`${oldestDay}T00:00:00Z`);
  if (!Number.isFinite(today) || !Number.isFinite(oldest)) return none;
  const windowStart = today - (requestedDays - 1) * DAY_MS;
  const effective = Math.max(windowStart, oldest);
  const covered = Math.min(requestedDays, Math.max(0, Math.round((today - effective) / DAY_MS) + 1));
  return {
    window_requested_days: requestedDays,
    window_covered_days: covered,
    window_fully_covered: covered >= requestedDays,
  };
}

export async function getCensusSummary(chain: string | null, window: CensusWindow): Promise<CensusSummary> {
  const db = getDb();
  const empty: CensusSummary = {
    chain: chain ?? "all",
    window,
    settlements_raw: 0,
    settlements_real: 0,
    wash: { self_deal: 0, circular: 0, test: 0, measurement: 0 },
    attribution: { confirmed: 0, probable: 0, unmatched: 0 },
    unique_payers_raw: 0,
    unique_payers_real: 0,
    unique_payees_real: 0,
    endpoints_with_real_settlement: 0,
    by_source: { l1_purchase: 0, payments_api: 0, chain_index: 0 },
    indexed_since: {
      all: null,
      byChain: {},
      all_chains_since: null,
      ...windowCoverage(null, new Date().toISOString().slice(0, 10), window === "7d" ? 7 : 30),
      note: CENSUS_INDEXED_SINCE_NOTE,
    },
    definition: CENSUS_DEFINITION,
    disclaimer: CENSUS_DISCLAIMER,
    retrievedAt: new Date().toISOString(),
  };
  if (!db) return empty;
  const days = window === "7d" ? 7 : 30;
  const chainRaw = chain ? sql`AND chain = ${chain}` : sql``;
  // 生行 ∪ 日次集約。1 件の決済がこの 2 つに同時に載ることはない
  // （rollup.ts が「消して畳む」を単一文でやる）ので、足すだけで正確。
  // 集約がまだ 1 行も無ければ、これは生行だけの計算とまったく同じ式になる。
  // 2026-12-24: 盲検の財布を外す条件（settlementPayerPublic）は payer_id だけで決まる。以前は 7d/30d の行ごとに
  // 当てていて、本番の約 696 万行で GET /api/v1/census/summary が約 30 秒・504 になった。先に
  // (payer_id, payee_id, endpoint_id, wash_flag, source, attribution) で畳み、畳んだ行にだけ当てる。
  // 数・重複なしの人数は同じ（tests/census-summary-fold.pg.test.ts が直前の SQL と比べる）。
  const union = (daily: boolean) => sql`
      WITH g AS (
        SELECT payer_id, payee_id, endpoint_id, wash_flag, source, attribution, sum(n)::bigint AS n
        FROM (
          SELECT payer_id, payee_id, endpoint_id, wash_flag, source, attribution, 1::bigint AS n
          FROM settlements
          WHERE ${SETTLEMENT_DAY} > ${UTC_TODAY} - ${days}::int ${chainRaw}
          ${
            daily
              ? sql`UNION ALL
          SELECT payer_id, payee_id, endpoint_id, wash_flag, source, attribution, n::bigint
          FROM settlement_daily
          WHERE day > ${UTC_TODAY} - ${days}::int ${chainRaw}`
              : sql``
          }
        ) r
        GROUP BY payer_id, payee_id, endpoint_id, wash_flag, source, attribution
      ),
      u AS (
        SELECT payer_id, payee_id, endpoint_id, wash_flag, source, attribution, n FROM g
        WHERE ${sql.raw(settlementPayerPublic("g.payer_id"))}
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
  // 索引の最古の日。**窓に関係なく**、生行 ∪ 日次集約のいちばん古い UTC 日を
  // チェーンごとに 1 文で取る。生行だけを見ると、畳んだ日（集約にしか無い日）を
  // 見落として「索引はもっと新しい」と過小に名乗ってしまう。
  // 盲検の判定は payer 単位なので、(chain, payer_id) で畳んでから外し、chain ごとに min を取る。
  // 日付への変換は行ごとではなく、畳んだ最小の時刻に 1 回だけ掛ける（SETTLEMENT_DAY と同じ式・min と順序は変わらない）。
  const oldestPerChain = (daily: boolean) => sql`
      WITH g AS (
        SELECT chain, payer_id, min(d) AS d
        FROM (
          SELECT chain, payer_id, (min(coalesce(block_time, observed_at)) AT TIME ZONE 'UTC')::date AS d
          FROM settlements WHERE true ${chainRaw}
          GROUP BY chain, payer_id
          ${
            daily
              ? sql`UNION ALL
          SELECT chain, payer_id, min(day) AS d
          FROM settlement_daily WHERE true ${chainRaw}
          GROUP BY chain, payer_id`
              : sql``
          }
        ) r
        GROUP BY chain, payer_id
      ),
      u AS (
        SELECT chain, d FROM g
        WHERE ${sql.raw(settlementPayerPublic("g.payer_id"))}
      )
      SELECT (SELECT ${UTC_TODAY})::text AS today, chain, min(d)::text AS oldest
      FROM u WHERE d IS NOT NULL GROUP BY chain
    `;
  // 2 文だが往復は 1 回ぶんの待ち時間で済む（neon-http は 1 execute = 1 HTTP）。
  const [rows, sinceRows] = await Promise.all([
    withDailyFallback(
      async () => rowsOf<Record<string, number | string | null>>(await db.execute(union(true))),
      async () => rowsOf<Record<string, number | string | null>>(await db.execute(union(false))),
    ),
    withDailyFallback(
      async () => rowsOf<{ today: string; chain: string; oldest: string }>(await db.execute(oldestPerChain(true))),
      async () => rowsOf<{ today: string; chain: string; oldest: string }>(await db.execute(oldestPerChain(false))),
    ),
  ]);
  const byChain: Record<string, string> = {};
  for (const row of sinceRows) {
    if (row.chain && row.oldest) byChain[row.chain] = row.oldest;
  }
  // ISO の日付は辞書順が時系列順。最も古い日が all、最も新しい日が
  // 「どのチェーンも索引されている日」。
  const daysIndexed = Object.values(byChain).sort();
  const oldestAll = daysIndexed[0] ?? null;
  const allChainsSince = daysIndexed.length > 0 ? daysIndexed[daysIndexed.length - 1] : null;
  // UTC の今日は DB から取る（件数を数えた窓と同じ now() を使う）。索引が
  // 空で行が返らないときだけ JS の UTC 日付に落とす（どちらも UTC）。
  const todayUtc = sinceRows[0]?.today ?? new Date().toISOString().slice(0, 10);
  const r = rows[0] ?? {};
  const n = (k: string) => Number(r[k] ?? 0);
  return {
    ...empty,
    settlements_raw: n("raw"),
    settlements_real: n("real"),
    wash: { self_deal: n("self_deal"), circular: n("circular"), test: n("test"), measurement: n("measurement") },
    attribution: { confirmed: n("confirmed"), probable: n("probable"), unmatched: n("unmatched") },
    unique_payers_raw: n("payers_raw"),
    unique_payers_real: n("payers_real"),
    unique_payees_real: n("payees_real"),
    endpoints_with_real_settlement: n("endpoints_real"),
    by_source: { l1_purchase: n("src_l1"), payments_api: n("src_api"), chain_index: n("src_chain") },
    indexed_since: {
      all: oldestAll,
      byChain,
      all_chains_since: allChainsSince,
      // 2026-11-02（監査 M11）: chain 未指定は all_chains_since で判定する。oldestAll では、窓の途中から始まるチェーンが
      // あっても true になり、「false なら件数は下限」の説明と逆になった。chain 指定は byChain が 1 件なので同じ日。
      ...windowCoverage(allChainsSince, todayUtc, days),
      note: CENSUS_INDEXED_SINCE_NOTE,
    },
  };
}

function demandPayersFromJson(
  raw: unknown,
): DemandShapeRow[] {
  if (!Array.isArray(raw)) return [];
  const out: DemandShapeRow[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const payer = (item as { payer?: unknown }).payer;
    const n = (item as { n?: unknown }).n;
    const amount = (item as { amount?: unknown }).amount;
    if (typeof payer !== "string" || payer === "") continue;
    const count = Number(n ?? 0);
    if (!Number.isFinite(count) || count <= 0) continue;
    let amountUnits: bigint | null = null;
    if (amount !== null && amount !== undefined) {
      const s = typeof amount === "string" ? amount : String(amount);
      if (/^[0-9]+$/.test(s)) amountUnits = BigInt(s);
    }
    out.push({ payer, n: count, amountUnits });
  }
  return out;
}

/** 1 つの endpoint/payee の 30 日窓: 件数と需要の形の材料を 1 問い合わせで返す。 */
export async function getSettlementWindowData(
  where: { endpointId?: string; payeeId?: string },
  days = 30,
): Promise<SettlementWindowData> {
  const empty: SettlementWindowData = { raw: 0, real: 0, test: 0, measurement: 0, uniquePayersReal: 0, demandRows: [] };
  const db = getDb();
  if (!db) return empty;
  const cond = where.endpointId
    ? sql`endpoint_id = ${where.endpointId}::uuid`
    : where.payeeId
      ? sql`payee_id = ${where.payeeId}`
      : sql`false`;
  // 2026-12-08: 盲検の財布を外す条件（settlementPayerPublic）は payer_id だけで決まる。以前は 30 日の行ごとに
  // 当てていて、行の多い売り手（120 万行・260 万行）で行数×盲検の財布の数だけ lower() と LIKE が回り、
  // この 1 本が 18〜30 秒かかって GET /api/v1/check の初回が 504 になった。先に (payer_id, wash_flag) で畳み、
  // 畳んだ行（数百〜数千）にだけ当てる。数・需要の形の答えは同じ（本番で同じ値を確かめた）。
  const q = (daily: boolean) => sql`
      WITH g AS (
        SELECT payer_id, wash_flag,
               sum(n)::bigint AS n,
               sum(amt) AS amt_sum,
               count(*) FILTER (WHERE amt IS NULL)::int AS null_amt
        FROM (
          SELECT payer_id, wash_flag,
            CASE WHEN amount ~ '^[0-9]+$' THEN amount::numeric ELSE NULL END AS amt,
            1::bigint AS n
          FROM settlements
          WHERE ${cond} AND ${SETTLEMENT_DAY} > ${UTC_TODAY} - ${days}::int
          ${
            daily
              ? sql`UNION ALL
          SELECT payer_id, wash_flag, amount_sum AS amt, n::bigint
          FROM settlement_daily
          WHERE ${cond} AND day > ${UTC_TODAY} - ${days}::int`
              : sql``
          }
        ) r
        GROUP BY payer_id, wash_flag
      ),
      u AS (
        SELECT payer_id, wash_flag, n, amt_sum, null_amt FROM g
        WHERE ${sql.raw(settlementPayerPublic("g.payer_id"))}
      )
      SELECT coalesce(sum(n), 0)::int AS raw,
             coalesce(sum(n) FILTER (WHERE wash_flag = 'none'), 0)::int AS real,
             coalesce(sum(n) FILTER (WHERE wash_flag = 'test'), 0)::int AS test,
             coalesce(sum(n) FILTER (WHERE wash_flag = 'measurement'), 0)::int AS measurement,
             count(DISTINCT payer_id) FILTER (WHERE wash_flag = 'none')::int AS payers,
             coalesce((
               SELECT json_agg(json_build_object(
                 'payer', payer_id,
                 'n', n::int,
                 'amount', CASE WHEN null_amt = 0 AND amt_sum IS NOT NULL THEN amt_sum::text ELSE NULL END
               ) ORDER BY payer_id)
               FROM u
               WHERE wash_flag = 'none' AND payer_id IS NOT NULL
             ), '[]'::json) AS demand_payers
      FROM u
    `;
  type Row = {
    raw: number;
    real: number;
    test: number;
    measurement: number;
    payers: number;
    demand_payers: unknown;
  };
  const rows = await withDailyFallback(
    async () => rowsOf<Row>(await db.execute(q(true))),
    async () => rowsOf<Row>(await db.execute(q(false))),
  );
  const r = rows[0];
  return {
    raw: Number(r?.raw ?? 0),
    real: Number(r?.real ?? 0),
    test: Number(r?.test ?? 0),
    measurement: Number(r?.measurement ?? 0),
    uniquePayersReal: Number(r?.payers ?? 0),
    demandRows: demandPayersFromJson(r?.demand_payers),
  };
}

/** 1 つの endpoint/payee の 30 日実需（seller_facts 用）。 */
export async function getSettlementCounts(
  where: { endpointId?: string; payeeId?: string },
  days = 30,
): Promise<SettlementCounts> {
  const { demandRows: _rows, ...counts } = await getSettlementWindowData(where, days);
  return counts;
}
