// 1 ホストの直近 30 日。網は問わない。公開の盲検行は出さない。
// 分類は lost-sales.ts。ここは根拠の列を読むだけ。
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { sellerHostResourceKeyWhere } from "./host";
import {
  LOST_SALES_WINDOW_DAYS,
  evidenceFromDbRow,
  summarizeLostSales,
  type SellerLostSalesRead,
} from "./lost-sales";

type Db = NonNullable<ReturnType<typeof getDb>>;

const LOST_STATUSES = ["settle_failed", "no_eligible_accept", "price_mismatch", "payto_mismatch", "delivered_no_receipt"] as const;

/** これを超えたホストは件数を出さない（途中までの数を全件のように出さない）。 */
const ROW_CAP = 2000;

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

export async function readSellerLostSales(db: Db, host: string): Promise<SellerLostSalesRead> {
  const fetchedAt = new Date().toISOString();
  const raw = await db.execute(sql`
    SELECT
      pu.endpoint_id::text AS endpoint_id,
      e.resource_key,
      e.resource_url,
      to_char(pu.attempted_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS attempted_at,
      pu.status,
      pu.http_status_paid,
      CASE WHEN jsonb_typeof(pu.raw_settlement) = 'object' THEN left(pu.raw_settlement->>'errorReason', 800) END AS error_reason,
      (jsonb_typeof(pu.raw_settlement) = 'object' AND (pu.raw_settlement->>'success') = 'true') AS receipt_success,
      (pu.auth_nonce IS NOT NULL AND btrim(pu.auth_nonce) <> '') AS has_nonce,
      pu.spent_units,
      -- 数字が lateChainRead にあるときだけ。無い行を 0 にすると、未読を着金なしと読む。
      CASE
        WHEN jsonb_typeof(pu.raw_response_meta->'lateChainRead') = 'object'
         AND (pu.raw_response_meta->'lateChainRead'->>'exactTransfers') ~ '^[0-9]{1,9}$'
        THEN (pu.raw_response_meta->'lateChainRead'->>'exactTransfers')::int
        ELSE NULL
      END AS exact_transfers,
      CASE WHEN jsonb_typeof(pu.raw_response_meta) = 'object'
        THEN left(coalesce(pu.raw_response_meta->>'detail', pu.raw_response_meta->>'reason', pu.raw_response_meta->>'note'), 80)
      END AS refusal,
      CASE WHEN jsonb_typeof(pu.raw_response_meta) = 'object' THEN left(pu.raw_response_meta->>'protocol', 24) END AS protocol,
      e.network AS catalog_network,
      pu.network,
      CASE WHEN jsonb_typeof(pu.raw_response_meta) = 'object' THEN left(pu.raw_response_meta->>'declaredAmount', 40) END AS declared_amount,
      CASE WHEN jsonb_typeof(pu.raw_response_meta) = 'object' THEN left(pu.raw_response_meta->>'declaredPayTo', 120) END AS declared_pay_to,
      CASE WHEN jsonb_typeof(pu.raw_response_meta->'challengeAccepts') = 'array' THEN (
        SELECT jsonb_agg(jsonb_build_object(
          'amount', left(coalesce(a->>'amount', a->>'maxAmountRequired'), 40),
          'payTo', left(a->>'payTo', 120)))
        FROM (
          SELECT a FROM jsonb_array_elements(pu.raw_response_meta->'challengeAccepts') a
          WHERE jsonb_typeof(a) = 'object'
          LIMIT 8
        ) x
      ) END AS accepts,
      pu.payload_non_empty,
      (pu.tx_hash IS NOT NULL AND btrim(pu.tx_hash) <> '') AS has_tx
    FROM x402_l1_purchases pu
    JOIN x402_endpoints e ON e.id = pu.endpoint_id
    WHERE ${sellerHostResourceKeyWhere(sql`e.resource_key`, host)}
      AND pu.attempted_at >= now() - make_interval(days => ${LOST_SALES_WINDOW_DAYS}::int)
      AND pu.status IN (${sql.join(
        LOST_STATUSES.map((s) => sql`${s}`),
        sql`, `,
      )})
      AND ${sql.raw(publicPurchaseVisible("pu"))}
    ORDER BY pu.attempted_at DESC, pu.id DESC
    LIMIT ${ROW_CAP + 1}
  `);
  const rows = rowsOf(raw);
  if (rows.length > ROW_CAP) return { ok: false, reason: "capped" };
  return summarizeLostSales(
    rows.map((r) => ({
      endpointId: String(r.endpoint_id),
      resourceKey: typeof r.resource_key === "string" ? r.resource_key : "",
      resourceUrl: typeof r.resource_url === "string" ? r.resource_url : "",
      attemptedAt: typeof r.attempted_at === "string" ? r.attempted_at : "",
      evidence: evidenceFromDbRow(r),
    })),
    fetchedAt,
  );
}
