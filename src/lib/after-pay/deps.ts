// 本番の読み手。チェーンは payment-proof の読み手（新しい RPC の契約はしない）。
// 掲載は x402_endpoints の「同じ URL・method の全部の行」と各行の raw_accepts（全部の accepts）。
// pay_to / payee_id は accepts[0] の代表なので、それだけで照合すると正当な支払いを mismatch にする（2026-12-08 確認役の指摘）。
// 届いたかは delivery 欄（sellers.json と同じスナップショット・status='active' の行だけ）を、払ったチェーンで絞って読む。
// DB が無ければ null（route は 503）。
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { timedDbExecute } from "@/lib/db/miss-timing";
import { bazaarCatalogProbeMethod, bazaarDeliveryFieldFromFeedRow } from "@/lib/delivery/bazaar-field";
import { getDeliveryFeedSnapshotCached } from "@/lib/delivery/sellers-feed-cache";
import { rowMatchesNetwork, type DeliveryFeedRow } from "@/lib/delivery/sellers-feed";
import { canonicalUrl, resourceId as toResourceId } from "@/lib/ids/canonical";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { networkFilterIds } from "@/lib/observatory/chains";
import { uuidArray } from "@/lib/find/pay-with";
import { readPaymentProof } from "@/lib/payment-proof/handle";
import { resolve, type EndpointRef } from "@/lib/resolve/lookup";
import { rowsOf } from "@/lib/settlements/upsert";
import { declaredFromAccept, sameNetwork, type AfterPayCandidate, type AfterPayDeliveryQuery, type AfterPayDeps, type PastPayee } from "./check";

const ROWS_MAX = 50;

type Row = {
  observatory_id: string;
  endpoint_hash: string | null;
  resource_id: string | null;
  canonical_url: string;
  method: string;
  payee_id: string | null;
  status: string;
  first_seen: string | null;
  last_seen: string | null;
  raw_accepts: unknown;
};

const SELECT = sql`
  SELECT id::text AS observatory_id, endpoint_hash, resource_id, coalesce(canonical_url, resource_url) AS canonical_url,
         coalesce(method, 'GET') AS method, payee_id, status, first_seen_at::text AS first_seen, last_seen_at::text AS last_seen,
         raw_accepts
  FROM x402_endpoints`;

/** 公開の EndpointRef（resolve と同じ形）と、raw_accepts の全部の宣言。 */
export function candidateOfRow(r: Row): AfterPayCandidate {
  const ref: EndpointRef = {
    endpoint_id: r.endpoint_hash ?? r.observatory_id,
    resource_id: r.resource_id,
    observatory_id: r.observatory_id,
    canonical_url: r.canonical_url,
    method: r.method,
    payee_id: r.payee_id,
    catalog_status: r.status === "active" ? "listed" : r.status === "delisted" ? "delisted" : "unknown",
    first_seen: r.first_seen,
    last_seen: r.last_seen,
  };
  const accepts = Array.isArray(r.raw_accepts) ? r.raw_accepts.map(declaredFromAccept).filter((d) => d !== null) : [];
  return { ref, accepts };
}

async function rowsByResourceIds(ids: string[]): Promise<AfterPayCandidate[]> {
  const db = getDb();
  if (!db || ids.length === 0) return [];
  const rows = rowsOf<Row>(
    await timedDbExecute(() =>
      db.execute(sql`${SELECT}
        WHERE resource_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
        ORDER BY status = 'active' DESC, last_seen_at DESC NULLS LAST LIMIT ${ROWS_MAX}`),
    ),
  );
  return rows.map(candidateOfRow);
}

async function listingsByUrl(url: string, method: string | null): Promise<AfterPayCandidate[]> {
  if (!canonicalUrl(url)) return [];
  const methods = method ? [method] : ["GET", "POST"];
  const exact = await rowsByResourceIds(methods.map((m) => toResourceId(m, url)));
  if (exact.length > 0) return exact;
  // 正規形で当たらない URL（クエリ付きの問いなど）は resolve の規則で 1 行を引き、その resource の全部の行を読む。
  for (const m of methods) {
    const r = await resolve(url, { method: m });
    if (r.resource?.resource_id) return rowsByResourceIds([r.resource.resource_id]);
  }
  return [];
}

async function listingsByTx(tx: string): Promise<AfterPayCandidate[]> {
  const r = await resolve(tx);
  if (!r.settlement || !r.resource?.resource_id) return [];
  return rowsByResourceIds([r.resource.resource_id]);
}

async function listingsByPayee(payeeId: string): Promise<AfterPayCandidate[]> {
  const db = getDb();
  if (!db) return [];
  const rows = rowsOf<Row>(
    await timedDbExecute(() =>
      db.execute(sql`${SELECT} WHERE payee_id = ${payeeId}
        ORDER BY status = 'active' DESC, last_seen_at DESC NULLS LAST LIMIT ${ROWS_MAX}`),
    ),
  );
  return rows.map(candidateOfRow);
}

/**
 * この出品（掲載の行）へ同じ網で vet402 自身が払い、チェーンで着金を確かめた受取先。
 * 掲載の履歴は持たないので、受取先が後から替わった支払いの照合に使う。公開してよい行だけ。
 */
export async function pastPayees(q: { endpointIds: string[]; network: string }): Promise<PastPayee[]> {
  const db = getDb();
  if (!db || q.endpointIds.length === 0) return [];
  const networks = sql.join(
    networkFilterIds(q.network).map((id) => sql`${id}`),
    sql`, `,
  );
  return rowsOf<PastPayee>(
    await timedDbExecute(() =>
      db.execute(sql`
        SELECT p.endpoint_id::text AS endpoint_id,
               CASE WHEN p.pay_to ILIKE '0x%' THEN lower(p.pay_to) ELSE p.pay_to END AS pay_to, count(*)::int AS settled_payments,
               to_char(max(p.attempted_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS last_settled_at
        FROM x402_l1_purchases p
        WHERE p.endpoint_id = ANY(${uuidArray(q.endpointIds)})
          AND p.network IN (${networks})
          AND p.pay_to IS NOT NULL
          AND p.status = 'settled' AND p.settlement_verified IS TRUE
          AND ${sql.raw(publicPurchaseVisible("p"))}
        GROUP BY 1, 2`),
    ),
  );
}

/**
 * sellers.json と同じ絞り方（rowMatchesNetwork: 行の払ったチェーン）で、同じ URL・method の行を選ぶ。
 * 払ったチェーンが一致する行だけを候補にし、その中で endpointId が一致する行を返す。無ければそのチェーンの先頭。どれも無ければ null。
 */
export function pickDeliveryRow(rows: readonly DeliveryFeedRow[], q: AfterPayDeliveryQuery): DeliveryFeedRow | null {
  const c = canonicalUrl(q.url);
  if (!c) return null;
  const method = bazaarCatalogProbeMethod(q.method);
  const sameListing = rows.filter((r) => {
    const rc = canonicalUrl(r.url);
    return rc !== null && rc.url === c.url && bazaarCatalogProbeMethod(r.method) === method && rowMatchesNetwork(r, q.network);
  });
  if (q.endpointId) {
    const exact = sameListing.find((r) => r.endpoint_id === q.endpointId);
    if (exact) return exact;
  }
  return sameListing.find((r) => r.network !== null && sameNetwork(r.network, q.network)) ?? sameListing[0] ?? null;
}

export function productionAfterPayDeps(): AfterPayDeps | null {
  const db = getDb();
  if (!db) return null;
  return {
    proof: (input) => readPaymentProof(input),
    listingsByUrl,
    listingsByTx,
    listingsByPayee,
    pastPayees,
    delivery: async (q) => {
      const snapshot = await getDeliveryFeedSnapshotCached(db);
      const row = pickDeliveryRow(snapshot.rows, q);
      return row ? { field: bazaarDeliveryFieldFromFeedRow(row), purchase_networks: row.window_purchase_networks } : null;
    },
  };
}
