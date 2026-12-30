// ============================================================
// network_unmatched の答えだけ: 聞かれたチェーンで vet402 が届いた購入を 1 件返す（2026-12-26）。
// 公開の check が使う「届いた」と同じ deliveredPredicate と publicPurchaseVisible。
// ============================================================
import { sql } from "drizzle-orm";
import { amountText, ledgerAmountOf } from "@/lib/answer-summary/amount";
import { usageChainOf } from "@/lib/api/decision-usage";
import { getDb } from "@/lib/db/client";
import { SHA256_HEX_RE } from "@/lib/ids/canonical";
import { explorerTxUrl } from "@/lib/observatory/chains";
import { deliveredPredicate } from "@/lib/observatory/delivery";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { recordUrlOf } from "@/lib/mcp/text";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export type DeliveredOnNetworkRow = {
  delivered_date: string;
  pay_to: string;
  /** 払った額（"0.002 USDC"）。資産の桁を知らない時は null。 */
  amount: string | null;
  /** 取引が1つに決まらない決済（まとめて精算する Gateway など）では null。 */
  tx_hash: string | null;
  explorer_url: string | null;
  record_url: string;
};

export type DeliveredOnNetwork =
  | DeliveredOnNetworkRow
  | { read_unavailable: true };

type Db = NonNullable<ReturnType<typeof getDb>>;

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** network_unmatched で欄に入れたときだけ付ける note（英文・設計の正典）。 */
export function networkUnmatchedDeliveredNote(row: DeliveredOnNetworkRow): string {
  return `vet402 has no listing for this URL on the requested network, so there is no verdict. vet402 did pay it there, and the content arrived on ${row.delivered_date}.`;
}

/**
 * 同じ resource_id のどの掲載の下でもよい。購入行の network が chain（usageChainOf 済み CAIP-2）と一致し、
 * 届いた・盲検を通した最新 1 件。無ければ null。DB を読めなければ { read_unavailable: true }。
 */
export async function readDeliveredOnNetwork(resourceId: string, chainCaip: string): Promise<DeliveredOnNetwork | null> {
  const chain = usageChainOf(chainCaip);
  if (!SHA256_HEX_RE.test(resourceId) || !chain) return null;
  const db = getDb();
  if (!db) return { read_unavailable: true };
  try {
    const raw = await db.execute(sql`
      SELECT to_char(pu.attempted_at AT TIME ZONE 'utc', 'YYYY-MM-DD') AS delivered_date,
             pu.pay_to,
             pu.asset,
             pu.amount_units::text AS amount_units,
             pu.tx_hash,
             pu.network,
             e.id::text AS observatory_id
      FROM x402_l1_purchases pu
      INNER JOIN x402_endpoints e ON e.id = pu.endpoint_id
      WHERE e.resource_id = ${resourceId}
        AND pu.network = ${chain}
        AND ${sql.raw(deliveredPredicate("pu"))}
        AND ${sql.raw(publicPurchaseVisible("pu"))}
      ORDER BY pu.attempted_at DESC, pu.id DESC
      LIMIT 1`);
    const row = rowsOf(raw)[0];
    if (!row) return null;
    const payTo = str(row.pay_to);
    const txHash = str(row.tx_hash);
    const observatoryId = str(row.observatory_id);
    const deliveredDate = str(row.delivered_date);
    // 届いた行はある。欄が欠けていても「記録が無い」とは答えない。
    if (!payTo || !observatoryId || !deliveredDate) return { read_unavailable: true };
    const network = str(row.network);
    const paid = network ? ledgerAmountOf(network, str(row.asset), str(row.amount_units)) : null;
    return {
      delivered_date: deliveredDate,
      pay_to: payTo,
      amount: paid ? amountText(paid) : null,
      tx_hash: txHash,
      explorer_url: txHash ? explorerTxUrl(network, txHash) : null,
      record_url: recordUrlOf(observatoryId),
    };
  } catch (error) {
    logServerErrorSafe("delivered_on_network", error);
    return { read_unavailable: true };
  }
}

/** pg 試験・報告用: readDeliveredOnNetwork と同じ WHERE の EXPLAIN（TEXT 1 行要約は呼び手）。 */
export async function explainDeliveredOnNetworkRead(db: Db, resourceId: string, chainCaip: string): Promise<string> {
  const chain = usageChainOf(chainCaip);
  const raw = await db.execute(sql`
    EXPLAIN (FORMAT TEXT)
    SELECT pu.id
    FROM x402_l1_purchases pu
    INNER JOIN x402_endpoints e ON e.id = pu.endpoint_id
    WHERE e.resource_id = ${resourceId}
      AND pu.network = ${chain}
      AND ${sql.raw(deliveredPredicate("pu"))}
      AND ${sql.raw(publicPurchaseVisible("pu"))}
    ORDER BY pu.attempted_at DESC, pu.id DESC
    LIMIT 1`);
  return rowsOf(raw)
    .map((r) => String(r["QUERY PLAN"] ?? ""))
    .join("\n");
}

export type NetworkUnmatchedDeliveredFields = {
  delivered_on_network: DeliveredOnNetwork | null;
  note: string | null;
};

export async function networkUnmatchedDeliveredFields(
  resourceId: string,
  network: string,
  read: (resourceId: string, chain: string) => Promise<DeliveredOnNetwork | null> = readDeliveredOnNetwork,
): Promise<NetworkUnmatchedDeliveredFields> {
  const chain = usageChainOf(network);
  if (!chain || !SHA256_HEX_RE.test(resourceId)) {
    return { delivered_on_network: null, note: null };
  }
  const row = await read(resourceId, chain);
  if (row === null) return { delivered_on_network: null, note: null };
  if ("read_unavailable" in row) return { delivered_on_network: row, note: null };
  return { delivered_on_network: row, note: networkUnmatchedDeliveredNote(row) };
}