// 本番の読み手。チェーンは payment-proof の読み手（新しい RPC の契約はしない）。
// 掲載は x402_endpoints の「同じ URL・method の全部の行」と各行の raw_accepts（全部の accepts）。
// pay_to / payee_id は accepts[0] の代表なので、それだけで照合すると正当な支払いを mismatch にする（2026-12-08 確認役の指摘）。
// 届いたかは delivery 欄（sellers.json と同じスナップショット・status='active' の行だけ）を、払ったチェーンで絞って読む。
// DB が無ければ null（route は 503）。
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { timedDbExecute } from "@/lib/db/miss-timing";
import { bazaarCatalogProbeMethod, bazaarDeliveryFieldFromFeedRow } from "@/lib/delivery/bazaar-field";
import { DeliveryFeedExportBusy, getDeliveryFeedSnapshotCached } from "@/lib/delivery/sellers-feed-cache";
import { rowMatchesNetwork, type DeliveryFeedRow } from "@/lib/delivery/sellers-feed";
import { canonicalUrl, resourceId as toResourceId } from "@/lib/ids/canonical";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { networkFilterIds } from "@/lib/observatory/chains";
import { deliveredPredicate } from "@/lib/observatory/delivery";
import { evmVerifyClientFor } from "@/lib/observatory/settlement-verify";
import { defaultTempoVerifyClient } from "@/lib/observatory/settlement-verify-tempo";
import { classifyPaymentNetwork } from "@/lib/payment-proof/chain";
import { uuidArray } from "@/lib/find/pay-with";
import { readPaymentProof, type PaymentProof } from "@/lib/payment-proof/handle";
import { resolve, type EndpointRef } from "@/lib/resolve/lookup";
import { rowsOf } from "@/lib/settlements/upsert";
import { shownSellerUrl } from "@/lib/short-url/seller-url";
import { keepAliveUntilSettled } from "@/lib/util/after-response";
import { AfterPayReadUnfinished, declaredFromAccept, sameNetwork, type AfterPayCandidate, type AfterPayDeliveryQuery, type AfterPayDeps, type OwnPurchase, type PastPayee, type PayToHosts } from "./check";
import { readAsksNow } from "./live-402";
import type { LastDelivered, Looked } from "./summary";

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
        ORDER BY status = 'active' DESC, last_seen_at DESC NULLS LAST, id ASC LIMIT ${ROWS_MAX}`),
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
        ORDER BY status = 'active' DESC, last_seen_at DESC NULLS LAST, id ASC LIMIT ${ROWS_MAX}`),
    ),
  );
  return rows.map(candidateOfRow);
}

const PAY_TO_ROWS_MAX = 200;
const PAY_TO_HOSTS_SHOWN = 3;

/**
 * 受取先を先頭に掲げる今の掲載のホスト（payee_id で 1 回引く。行の数で切る）。
 * 1 つの受取先に数万行ある時、計画は表を頭から読むが 200 行で止まる（8.8 万行の受取先で 4.3 ms・2026-12-28 の実測）。
 * 状態は SQL で絞らない: 当たる行が減ると、止まるまでに読む量が増える。
 */
export async function payToHosts(payeeId: string): Promise<PayToHosts | null> {
  const db = getDb();
  if (!db) throw new AfterPayReadUnfinished("no_db");
  const rows = rowsOf<{ url: string; status: string }>(
    await timedDbExecute(() =>
      db.execute(sql`SELECT coalesce(canonical_url, resource_url) AS url, status FROM x402_endpoints WHERE payee_id = ${payeeId} LIMIT ${PAY_TO_ROWS_MAX}`),
    ),
  );
  return payToHostsOf(rows);
}

/** 行の数の多いホストから 3 つ。今の掲載が無ければ null。上限まで読んで今の掲載が無い時は、無いと言えないので投げる。 */
export function payToHostsOf(rows: readonly { url: string; status: string }[]): PayToHosts | null {
  const full = rows.length >= PAY_TO_ROWS_MAX;
  const active = rows.filter((r) => r.status === "active");
  if (active.length === 0) {
    if (full) throw new AfterPayReadUnfinished("pay_to_rows_max");
    return null;
  }
  const counts = new Map<string, number>();
  for (const r of active) {
    // ホストの名前も売り手の選んだ文字なので、住所と同じ関門を通す。
    const shown = shownSellerUrl(URL.canParse(r.url) ? new URL("/", r.url).href : r.url);
    if (shown) counts.set(new URL(shown).hostname, (counts.get(new URL(shown).hostname) ?? 0) + 1);
  }
  const hosts = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([host]) => host);
  return { hosts: hosts.slice(0, PAY_TO_HOSTS_SHOWN), more_hosts: full || hosts.length > PAY_TO_HOSTS_SHOWN || hosts.length === 0 };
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

/**
 * 同じ網で vet402 自身がこの出品へ払い、届いた購入のうち最後の 1 件（check の verified_terms と同じ述語・公開してよい行だけ）。
 * 額は台帳の 6 桁。
 */
export async function lastDelivered(q: { endpointIds: string[]; network: string }): Promise<LastDelivered | null> {
  const db = getDb();
  if (!db || q.endpointIds.length === 0) return null;
  const networks = sql.join(
    networkFilterIds(q.network).map((id) => sql`${id}`),
    sql`, `,
  );
  const rows = rowsOf<LastDelivered>(
    await timedDbExecute(() =>
      db.execute(sql`
        SELECT p.id::text AS id,
               CASE WHEN p.pay_to ILIKE '0x%' THEN lower(p.pay_to) ELSE p.pay_to END AS pay_to, p.asset, p.amount_units,
               to_char(p.attempted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS delivered_at
        FROM x402_l1_purchases p
        WHERE p.endpoint_id = ANY(${uuidArray(q.endpointIds)})
          AND p.network IN (${networks})
          AND p.pay_to IS NOT NULL
          AND ${sql.raw(deliveredPredicate("p"))}
          AND ${sql.raw(publicPurchaseVisible("p"))}
        ORDER BY p.attempted_at DESC, p.id DESC LIMIT 1`),
    ),
  );
  return rows[0] ?? null;
}

/** 網と取引で vet402 の公開の購入を 1 行引く（一意索引 x402_l1_purchases_tx_unique）。公開でない行も、行が無い時も null。 */
export async function ownPurchase(q: { network: string; tx: string }): Promise<OwnPurchase | null> {
  const db = getDb();
  if (!db) return null;
  const rows = rowsOf<OwnPurchase & { tx_hash: string }>(
    await timedDbExecute(() =>
      db.execute(sql`
        SELECT p.endpoint_id::text AS endpoint_id, p.payer, p.tx_hash, e.method, e.canonical_url AS url, (${sql.raw(deliveredPredicate("p"))}) IS TRUE AS delivered,
               to_char(p.attempted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS attempted_at
        FROM x402_l1_purchases p
        LEFT JOIN x402_endpoints e ON e.id = p.endpoint_id
        WHERE p.tx_hash IS NOT NULL
          AND p.network = ${q.network}
          AND lower(p.tx_hash) = lower(${q.tx})
          AND ${sql.raw(publicPurchaseVisible("p"))}
        LIMIT 1`),
    ),
  );
  const row = rows[0];
  // hex は大小どちらでも同じ取引。base58 は大小で別の取引なので、そのまま一致した時だけ。
  if (!row || (!/^(?:0x)?[0-9a-fA-F]{64}$/.test(q.tx) && row.tx_hash !== q.tx)) return null;
  return { endpoint_id: row.endpoint_id, payer: row.payer, attempted_at: row.attempted_at, delivered: row.delivered, method: row.method, url: row.url };
}

/** 取引が入ったブロックの時刻。EVM の網だけを読む（ほかの網は not_looked_up）。 */
export async function paidAt(payment: PaymentProof, clientFor: typeof evmVerifyClientFor = evmVerifyClientFor): Promise<Looked<string>> {
  const net = classifyPaymentNetwork(payment.network);
  if (payment.block === null || net.kind !== "supported" || (net.network.kind !== "evm" && net.network.kind !== "tempo")) {
    return { state: "not_looked_up" };
  }
  const client = net.network.kind === "tempo" ? await defaultTempoVerifyClient() : clientFor(net.network.chain);
  if (!client) return { state: "could_not_read" };
  const block = await client.getBlock({ blockNumber: BigInt(payment.block) });
  return { state: "read", value: new Date(Number(block.timestamp) * 1000).toISOString() };
}

/**
 * 答え全体の時間の上限。route の maxDuration は 20 秒で、超えると本文の無い 504 になり、何も言えなくなる。
 * チェーンの読みは 8 秒で止まるので、残りで読めた分だけを返し、読み終わらなかった欄は「読み終わらなかった」と書く。
 */
export const AFTER_PAY_BUDGET_MS = 14_000;

/** POST /api/v1/after-pay と MCP check_after_payment の読み手。refund-basis は要約を使わないので productionAfterPayDeps のまま。 */
export function productionAfterPayAnswerDeps(): AfterPayDeps | null {
  const base = productionAfterPayDeps();
  if (!base) return null;
  return {
    ...base,
    delivery: async (q) => {
      const work = base.delivery(q);
      // 待つのをやめても読みは最後まで走らせる。途中で止まると、共有の読みを待つ次の答えまで止まる。
      keepAliveUntilSettled(work);
      try {
        return await work;
      } catch (error) {
        if (error instanceof DeliveryFeedExportBusy) throw new AfterPayReadUnfinished("delivery_feed_busy");
        throw error;
      }
    },
    lastDelivered,
    ownPurchase,
    payToHosts,
    asksNow: (q) => readAsksNow(q),
    paidAt: (payment) => paidAt(payment),
    budgetMs: AFTER_PAY_BUDGET_MS,
  };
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
