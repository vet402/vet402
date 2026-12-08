// ============================================================
// L1 公開集計 SQL の単一正典（State of x402・信頼性レポートで同じ述語）。
// reader.ts の l1 集計（1255 行付近）と同じ status の IN 句・delivery 述語。
// ============================================================
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { DELIVERY_LEDGER_ENDPOINT_SOURCE } from "./delivery-ledger-source";
import {
  deliveredPredicate,
  inconclusivePredicate,
  inconclusiveSettledPredicate,
  settledResultUnseenPredicate,
} from "./delivery";

/**
 * Paid attempt denominator shared by getObservatoryStats, purchases API, and
 * per-endpoint receipts so "attempts" never disagrees across surfaces.
 */
export const PAID_ATTEMPT_STATUSES = [
  "settled",
  "settle_failed",
  "delivered_no_receipt",
  // 2026-08-23: 署名して実際に払った試行なので分母に入れる。ここから外すと、
  // 不都合な結果を自分の公表決済率から静かに落とすことになる。
  "settle_claimed_unverifiable",
  // 2026-08-23 C-4: 決済を主張されたがまだ照合していない / 照合して一致しなかった。
  // どちらも我々は実際に払っている。分母から外せば決済率が都合よく上がる。
  "settle_claimed",
  "settle_claim_refuted",
] as const;

/**
 * 公開の L1 総数から、vet402-solana の公開データの台帳を写した出品（source = vet402_delivery_ledger）の購入を外す
 * 述語（2026-12-06）。台帳は別の測定系（毎日の測り直し・応答のハッシュ無し）なので、公開済みの総数を動かさない。
 * 売り手ごとの判定（decide の facts・/check・記録頁・purchases API）はこの述語を使わず、行を読む。
 * alias は購入表の別名（無ければ表名で修飾する。相関サブクエリの中で列が x402_endpoints に吸われないように）。
 */
export function notDeliveryLedgerPurchaseSql(alias = ""): string {
  if (alias !== "" && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) {
    throw new Error(`notDeliveryLedgerPurchaseSql: alias must be a plain identifier, got ${JSON.stringify(alias)}`);
  }
  const col = `${alias === "" ? "x402_l1_purchases" : alias}.endpoint_id`;
  return `NOT EXISTS (SELECT 1 FROM x402_endpoints dle WHERE dle.id = ${col} AND dle.source = '${DELIVERY_LEDGER_ENDPOINT_SOURCE}')`;
}

export function l1PublicAggregateStatusInClause(): string {
  return PAID_ATTEMPT_STATUSES.map((s) => `'${s}'`).join(", ");
}

export function l1PublicAggregateWindowClause(windowDays: number): string {
  if (!Number.isFinite(windowDays) || windowDays < 0) {
    throw new RangeError("windowDays must be a non-negative finite number");
  }
  return `attempted_at >= now() - interval '${windowDays} days'`;
}

/** Full SELECT metrics fragment as plain SQL (tests compare to reader l1). */
export function l1PublicAggregateMetricsSelectPlain(tableAlias = ""): string {
  const prefix = tableAlias ? `${tableAlias}.` : "";
  const dp = deliveredPredicate(tableAlias);
  const ip = inconclusivePredicate(tableAlias);
  const isp = inconclusiveSettledPredicate(tableAlias);
  // 2026-12-08.1: settled のうち 202 Accepted・HTTP の答えなし（vet402 が結果を見届けていない）。settledNotDelivered から外す。
  const rup = settledResultUnseenPredicate(tableAlias);
  return `count(*)::int AS attempts,
               count(*) FILTER (WHERE ${prefix}status = 'settled')::int AS settled,
               count(*) FILTER (WHERE ${dp})::int AS delivered,
               count(*) FILTER (WHERE ${ip})::int AS inconclusive,
               count(*) FILTER (WHERE ${isp})::int AS inconclusive_settled,
               count(*) FILTER (WHERE ${rup})::int AS settled_result_unseen`;
}

/**
 * The SQL the reliability report executes (one source: reader.ts の l1 集計も同じ
 * l1PublicAggregateMetricsSelectPlain と l1PublicAggregateStatusInClause を使う)。
 * windowDays が null なら窓なし（state の l1 と同じ母集団）。
 */
export function reliabilitySql(windowDays: number | null, groupByNetwork = false): string {
  const statusIn = l1PublicAggregateStatusInClause();
  const window = windowDays === null ? "" : `\n          AND ${l1PublicAggregateWindowClause(windowDays)}`;
  const metrics = l1PublicAggregateMetricsSelectPlain();
  const head = groupByNetwork ? "network,\n               " : "";
  const group = groupByNetwork ? "\n        GROUP BY network" : "";
  return `SELECT ${head}${metrics}
        FROM x402_l1_purchases
        WHERE ${publicPurchaseVisible("x402_l1_purchases")}
          AND ${notDeliveryLedgerPurchaseSql()}
          AND status IN (${statusIn})${window}${group}`;
}
