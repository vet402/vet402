// ============================================================
// §8.2 買い手事実（Payer / Agent）。主材料は実決済の多様性・シビル信号。
// 自己申告のバッジではない。ERC-8004 identity は加点材料に留める（判定側で weight 0.05 相当）。
//
//   settled_count_30d / unique_payees_30d  settlements（wash 'none'）から
//   short_interval_payment_rate             同じ resource への支払いの間隔のうち 60 秒以内の割合（判定には使わない）
//   retry_burst_rate                        上の古い名前。同じ値（2026-11-02.3 から deprecated）
//   sybil.shared_funder                     funder_wallets で他の payer と funder を共有
//   sybil.multi_agent_owner                 8004 owner が 3 体以上を保有
//   erc8004.feedback_with_payment_proof_ratio  同 payer の feedback のうち settlements に tx がある比率
// 読めなかった入力は sybil.unavailable に名指しで残す（判定は fail-closed）。理由はサーバログへ（2026-11-02）。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { parsePartyId, agentId8004 } from "@/lib/ids/canonical";
import { RAW_RETENTION_DAYS, SETTLEMENT_DAY, UTC_TODAY, withDailyFallback } from "@/lib/settlements/rollup";
import { rowsOf } from "@/lib/settlements/upsert";
import { logServerErrorChainSafe } from "@/lib/util/log-safe";
import { isBlindNow } from "@/lib/observatory/blind";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import type { BuyerFacts } from "./types";

export const SHORT_INTERVAL_WINDOW_MS = 60_000;
export const MULTI_AGENT_OWNER_MIN = 3;

/**
 * 短い間隔の支払いの割合の定義（純関数）: (resource_id, 時刻) の列から、同じ resource への間隔のうち 60 秒以内の割合を出す。
 * 間隔が 1 つも無ければ null。本番は同じ定義を SQL で全行に当てる（loadBuyerFacts。tests/buyer-facts-burst-window.pg.test.ts が
 * 一致を固定する）。settlements は決済済みの送金で、断られて署名し直した試行を表さない。毎分同じ API を使う買い手も高く出る
 * ので、リトライとは読まない（2026-11-02.3）。
 */
export function shortIntervalPaymentRate(events: readonly { resourceId: string | null; at: Date }[]): number | null {
  const byResource = new Map<string, number[]>();
  for (const e of events) {
    const key = e.resourceId ?? "";
    if (!key) continue;
    const list = byResource.get(key) ?? [];
    list.push(e.at.getTime());
    byResource.set(key, list);
  }
  let total = 0;
  let bursts = 0;
  for (const times of byResource.values()) {
    times.sort((a, b) => a - b);
    for (let i = 1; i < times.length; i++) {
      total++;
      if (times[i] - times[i - 1] <= SHORT_INTERVAL_WINDOW_MS) bursts++;
    }
  }
  return total === 0 ? null : bursts / total;
}

export async function loadBuyerFacts(payerId: string): Promise<BuyerFacts> {
  const db = getDb();
  const parsed = parsePartyId(payerId);
  const empty: BuyerFacts = {
    settled_count_30d: 0,
    unique_payees_30d: 0,
    short_interval_payment_rate: null,
    retry_burst_rate: null,
    sybil: { multi_agent_owner: false, shared_funder: false, cluster_id: null, unavailable: [] },
    erc8004: { agent_id: null, feedback_with_payment_proof_ratio: null },
    first_seen: null,
    last_seen: null,
  };
  if (!db || !parsed) return { ...empty, sybil: { ...empty.sybil, unavailable: ["settlements"] } };
  if (parsed.chain.startsWith("eip155:")) {
    try {
      const activeBlind = rowsOf<{ blind_until: string | null }>(
        await db.execute(sql`
          SELECT blind_until::text AS blind_until
          FROM x402_l1_purchases
          -- blind-allow: active blind payer lookup for /decide buyer facts, not a public reader
          WHERE payer IS NOT NULL
            AND lower(payer) = ${parsed.address.toLowerCase()}
            AND blind_until IS NOT NULL
            AND blind_until > now()
          LIMIT 1
        `),
      )[0];
      if (activeBlind?.blind_until && isBlindNow({ blind_until: activeBlind.blind_until })) {
        return { ...empty, sybil: { ...empty.sybil, unavailable: ["blind_payer_active"] } };
      }
    } catch (error) {
      if (!isMissingSchemaError(error)) throw error;
    }
  }
  const unavailable: string[] = [];

  // 2026-09-04 W15: 生行は直近 RAW_RETENTION_DAYS 日しか残らない（rollup.ts）。
  // 30 日の実績を生行だけで数えると、保存の都合で「30 日」が静かに「7 日」に
  // すり替わる。日次集約と足して数える——集約は payee_id を鍵に持つので
  // 件数も取引先数も正確に出る。畳んだ日の時刻は日単位まで（個票は残らない）。
  type Agg = { n: number; payees: number; first_seen: string | null; last_seen: string | null };
  const aggSql = (daily: boolean) => sql`
      WITH u AS (
        SELECT payee_id, coalesce(block_time, observed_at) AS at, 1::bigint AS n
        FROM settlements
        WHERE payer_id = ${payerId} AND wash_flag IN ('none', 'measurement') AND ${SETTLEMENT_DAY} > ${UTC_TODAY} - 30
        ${
          daily
            ? sql`UNION ALL
        SELECT payee_id, (day::timestamp AT TIME ZONE 'UTC') AS at, n::bigint
        FROM settlement_daily
        WHERE payer_id = ${payerId} AND wash_flag IN ('none', 'measurement') AND day > ${UTC_TODAY} - 30`
            : sql``
        }
      )
      SELECT coalesce(sum(n), 0)::int AS n, count(DISTINCT payee_id)::int AS payees,
             min(at)::text AS first_seen, max(at)::text AS last_seen
      FROM u
    `;
  const agg = (
    await withDailyFallback(
      async () => rowsOf<Agg>(await db.execute(aggSql(true))),
      async () => rowsOf<Agg>(await db.execute(aggSql(false))),
    )
  )[0];
  // 生涯の初回観測。集約の保持期間（DAILY_RETENTION_DAYS）より古い活動は
  // 残っていないので、実際には「保持している範囲での初回」に縮む。null には
  // せず最も古い保持データを返す——/decision の「新規（7 日未満）」判定は
  // 保守側（WARN が出やすい方）へ振れるだけで、fail-open にはならない。
  const rawFirstSeen = sql`(SELECT min(coalesce(block_time, observed_at)) FROM settlements WHERE payer_id = ${payerId})`;
  const lifetime = (
    await withDailyFallback(
      async () =>
        rowsOf<{ first_seen: string | null }>(
          await db.execute(sql`
            SELECT least(
              ${rawFirstSeen},
              (SELECT (min(day)::timestamp AT TIME ZONE 'UTC') FROM settlement_daily WHERE payer_id = ${payerId})
            )::text AS first_seen
          `),
        ),
      async () =>
        rowsOf<{ first_seen: string | null }>(await db.execute(sql`SELECT ${rawFirstSeen}::text AS first_seen`)),
    )
  )[0];

  // short_interval_payment_rate は「60 秒以内の間隔」なので個票の時刻が要る。畳んだ日の
  // 時刻は残らないため、これだけは生行の窓（RAW_RETENTION_DAYS 日）で測る。
  // 30 日ぶんを日次集約から復元することはできない（丸めた値を出すよりも、
  // 短い窓の正しい値を出す）。
  //
  // 2026-11-02（監査 M1）: 行を読まずに SQL で数える。`ORDER BY at ASC LIMIT 2000` で窓の古い方だけを読んでいて、
  // 30 日で 2,000 行を超える payer（116 件）は率が変わり、3 件は retry_burst の有無が実際と逆だった（付く 2・外れる 1）。
  // 最も行の多い payer（21 万行）でこの文は約 1 秒（判定は 5 分キャッシュ）。
  const burst = rowsOf<{ total: number; bursts: number }>(
    await db.execute(sql`
      WITH ev AS (
        SELECT resource_id, coalesce(block_time, observed_at) AS at FROM settlements
        WHERE payer_id = ${payerId} AND ${SETTLEMENT_DAY} > ${UTC_TODAY} - ${RAW_RETENTION_DAYS}::int
          AND coalesce(resource_id, '') <> ''
      ), gaps AS (
        SELECT at - lag(at) OVER (PARTITION BY resource_id ORDER BY at) AS gap FROM ev
      )
      SELECT count(gap)::int AS total,
             count(*) FILTER (WHERE gap <= ${sql.raw(`interval '${SHORT_INTERVAL_WINDOW_MS / 1000} seconds'`)})::int AS bursts
      FROM gaps
    `),
  )[0];
  const burstTotal = Number(burst?.total ?? 0);
  const shortIntervalRate = burstTotal === 0 ? null : Number(burst?.bursts ?? 0) / burstTotal;

  let sharedFunder = false;
  let clusterId: string | null = null;
  let multiAgentOwner = false;
  let agentId: string | null = null;
  let proofRatio: number | null = null;

  if (parsed.chain.startsWith("eip155:")) {
    const addr = parsed.address.toLowerCase();
    try {
      const f = rowsOf<{ funder: string; siblings: number }>(
        await db.execute(sql`
          SELECT f.funder, (SELECT count(*)::int FROM funder_wallets g WHERE lower(g.funder) = lower(f.funder) AND lower(g.wallet) <> ${addr}) AS siblings
          FROM funder_wallets f WHERE lower(f.wallet) = ${addr} LIMIT 1
        `),
      )[0];
      if (f) {
        clusterId = f.funder.toLowerCase();
        sharedFunder = Number(f.siblings) > 0;
      }
    } catch (error) {
      logServerErrorChainSafe("decision.buyer_facts.funder_index", error);
      unavailable.push("funder_index");
    }
    try {
      const { resolveAgentIdByWallet } = await import("@/lib/chain/agent-resolver");
      const id = await resolveAgentIdByWallet(addr as `0x${string}`);
      if (id !== null) {
        agentId = agentId8004(8453, id);
        // 2026-12-22 費用: 列を lower() で包むと索引が効かず、owner_agents（約 119 万行）と settlements を毎回全部読んでいた。
        // owner は owner-index-writer が小文字で書き、settlements の EVM の tx_hash も小文字で入る。
        const owner = rowsOf<{ owner: string; n: number }>(
          await db.execute(sql`
            SELECT o.owner, (SELECT count(*)::int FROM owner_agents p WHERE p.owner = o.owner) AS n
            FROM owner_agents o WHERE o.agent_id = ${id.toString()}::bigint LIMIT 1
          `),
        )[0];
        if (owner) multiAgentOwner = Number(owner.n) >= MULTI_AGENT_OWNER_MIN;
        const fb = rowsOf<{ total: number; proved: number }>(
          await db.execute(sql`
            SELECT count(*)::int AS total,
                   count(*) FILTER (WHERE EXISTS (SELECT 1 FROM settlements s WHERE s.tx_hash = lower(fe.tx_hash)))::int AS proved
            FROM feedback_events fe WHERE lower(fe.client_address) = ${addr}
          `),
        )[0];
        if (fb && Number(fb.total) > 0) proofRatio = Number(fb.proved) / Number(fb.total);
      }
    } catch (error) {
      // 2026-11-02（監査 H3）: 理由を捨てていたので、本番で全部 erc8004_unavailable になっても原因が読めなかった。
      logServerErrorChainSafe("decision.buyer_facts.erc8004", error);
      unavailable.push("erc8004");
    }
  }

  return {
    settled_count_30d: Number(agg?.n ?? 0),
    unique_payees_30d: Number(agg?.payees ?? 0),
    short_interval_payment_rate: shortIntervalRate,
    retry_burst_rate: shortIntervalRate,
    sybil: { multi_agent_owner: multiAgentOwner, shared_funder: sharedFunder, cluster_id: clusterId, unavailable },
    erc8004: { agent_id: agentId, feedback_with_payment_proof_ratio: proofRatio },
    first_seen: lifetime?.first_seen ?? agg?.first_seen ?? null,
    last_seen: agg?.last_seen ?? null,
  };
}
