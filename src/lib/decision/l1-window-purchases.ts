// ============================================================
// loadSellerFacts と配達フィードが共有する L1 窓の購入行（2026-10-28 点検 H1）。
// 30 日・attempted_at DESC・200 行（署名前の行も 200 に数える）。列と PurchaseInput の組み立ては 1 本。
// 2026-12-16: 読む出品は 1 つでも、同じ resource_id の兄弟の集合でもよい（PurchaseEndpointIds）。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { recordRowKey } from "@/lib/sellers/board";
import type { RecordSides } from "@/lib/sellers/board";
import { feedL1WindowClassifyColumnsSql } from "@/lib/sellers/reader";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import {
  asyncFinalMetaPairsSql,
  asyncMetaDeliveredSql,
  asyncResultDeliveredPredicate,
  deliveredHttpOnlyPredicate,
  deliveredPredicate,
} from "@/lib/observatory/delivery";
import { envelopeDiffersFromChallengeSql } from "@/lib/observatory/envelope-mismatch-sql";
import { resourceFromOtherRequestSql } from "@/lib/sellers/payment-shape-classification";
import { L1_WINDOW_DAYS } from "./rules";
import { parseL2Detail, type PurchaseInput, type SellerRowView } from "./purchase-input";

type Db = NonNullable<ReturnType<typeof getDb>>;

export const L1_WINDOW_PURCHASE_LIMIT = 200;

const WINDOW_INTERVAL = sql`(${L1_WINDOW_DAYS} * interval '1 day')`;

function sellerViewOfRow(r: Record<string, unknown>, sides: RecordSides | null | undefined): SellerRowView | null {
  if (!sides || typeof r.attempted_at_utc !== "string") return null;
  const shown = sides.rows.get(
    recordRowKey(r.attempted_at_utc, String(r.status), r.tx_hash === null || r.tx_hash === undefined ? null : String(r.tx_hash)),
  );
  return shown
    ? { bucket: shown.bucket, modeKey: shown.mode?.key ?? null, held: shown.held, money: shown.money, delivered: shown.bucket === "delivered" }
    : null;
}

/**
 * DB 行 → PurchaseInput（loadSellerFacts と同じ。sellerView は readRecordSides から）。
 * ownEndpointId を渡すと、別の出品（兄弟行）の行に siblingListing を立てる（L2 の材料にしない・2026-12-16）。
 */
export function purchaseInputFromL1WindowRow(
  r: Record<string, unknown>,
  sides: RecordSides | null | undefined,
  ownEndpointId?: string,
): PurchaseInput {
  let authNonce: string | null = null;
  if (typeof r.auth_nonce === "string" && r.auth_nonce !== "") authNonce = r.auth_nonce;
  else if (r.has_nonce === true || r.has_nonce === "t") authNonce = "1";
  return {
    attemptedAt: String(r.attempted_at),
    status: String(r.status),
    latencyMs: r.latency_ms === null || r.latency_ms === undefined ? null : Number(r.latency_ms),
    httpStatusPaid: r.http_status_paid === null || r.http_status_paid === undefined ? null : Number(r.http_status_paid),
    payloadNonEmpty: r.payload_non_empty === null || r.payload_non_empty === undefined ? null : Boolean(r.payload_non_empty),
    l2Schema: r.l2_schema === null || r.l2_schema === undefined ? null : String(r.l2_schema),
    txHash: r.tx_hash === null || r.tx_hash === undefined ? null : String(r.tx_hash),
    network: r.network === null || r.network === undefined ? null : String(r.network),
    l2Detail: parseL2Detail(r.l2_detail),
    ...(r.live_output_example !== null && r.live_output_example !== undefined
      ? { live402Output: { outputNode: r.live_output_node ?? null, example: r.live_output_example } }
      : {}),
    bodyHead: typeof r.body_head === "string" ? r.body_head : null,
    requestMeta:
      typeof r.request_meta === "object" && r.request_meta !== null && !Array.isArray(r.request_meta)
        ? (r.request_meta as Record<string, unknown>)
        : null,
    amountUnits: r.amount_units === null || r.amount_units === undefined ? null : String(r.amount_units),
    payer: r.payer === null || r.payer === undefined ? null : String(r.payer),
    settlementConfirmed: r.settlement_confirmed === null || r.settlement_confirmed === undefined ? null : Boolean(r.settlement_confirmed),
    sellerView: sellerViewOfRow(r, sides),
    authNonce,
    contentType: typeof r.content_type === "string" && r.content_type !== "" ? r.content_type : null,
    answerCheck:
      typeof r.answer_check === "object" && r.answer_check !== null && !Array.isArray(r.answer_check) ? r.answer_check : null,
    // 2026-12-08: 202 の結果を後で取りに行って届いたと確かめた行（request_meta.asyncDelivered・delivery.ts isDelivered）。
    asyncResultDelivered:
      typeof r.request_meta === "object" && r.request_meta !== null && (r.request_meta as Record<string, unknown>).asyncDelivered === true,
    ...(ownEndpointId !== undefined && typeof r.endpoint_id === "string" && r.endpoint_id !== ownEndpointId
      ? { siblingListing: true, endpointId: r.endpoint_id }
      : {}),
  };
}

/**
 * 2026-12-30.1: 購入の時の 402 の、出力の見本の schema の節（L2 = mismatch の行だけ）。1 段上の output が参照・組み合わせを
 * 使う、または節が無く schema のどこかに参照・組み合わせがある時は、必須の印を読み切れないので "unreadable" を返す
 * （オブジェクトでないので missingKeysOnlyInExample は false）。prefix は列の前に付ける別名（"pu." など）。
 */
function liveOutputNodeSql(prefix: string): string {
  const c = `${prefix}challenge_402`;
  return `CASE WHEN ${prefix}l2_schema = 'mismatch' THEN
             CASE WHEN ${c} #> '{document,extensions,bazaar,schema,properties,output}' ?| array['$ref','allOf','anyOf','oneOf','if'] THEN '"unreadable"'::jsonb
             ELSE coalesce(
               ${c} #> '{document,extensions,bazaar,schema,properties,output,properties,example}',
               CASE WHEN (${c} #> '{document,extensions,bazaar,schema}')::text ~ '"([$]ref|allOf|anyOf|oneOf|if)" *:' THEN '"unreadable"'::jsonb END
             ) END END`;
}

/** PurchaseInput を組むのに要る列（窓の読みと最後の配達の読みで同じ。テーブルの別名は p）。 */
const PURCHASE_INPUT_COLUMNS = sql`
    attempted_at::text AS attempted_at, status, latency_ms, http_status_paid, payload_non_empty, l2_schema,
    p.tx_hash, network,
           to_char(attempted_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS attempted_at_utc,
           CASE WHEN jsonb_typeof(raw_response_meta) = 'object' THEN left(raw_response_meta->>'contentType', 60) END AS content_type,
           raw_response_meta->'l2' AS l2_detail,
           ${sql.raw(liveOutputNodeSql(""))} AS live_output_node,
           CASE WHEN l2_schema = 'mismatch' THEN challenge_402 #> '{document,extensions,bazaar,info,output,example}' END AS live_output_example,
           CASE WHEN l2_schema = 'mismatch' AND jsonb_typeof(raw_response_meta) = 'object' THEN left(raw_response_meta->>'bodyHead', 500) END AS body_head,
           CASE WHEN jsonb_typeof(raw_response_meta) = 'object' THEN jsonb_strip_nulls(jsonb_build_object(
             'requestBody', CASE WHEN raw_response_meta ? 'requestBody' THEN
               CASE WHEN jsonb_typeof(raw_response_meta->'requestBody') = 'string' THEN to_jsonb(left(raw_response_meta->>'requestBody', 16)) ELSE 'true'::jsonb END END,
             'requestQuery', raw_response_meta->'requestQuery',
             'bodyHead', CASE WHEN status = 'settled' AND http_status_paid IN (400, 422) THEN left(raw_response_meta->>'bodyHead', 500) END,
             'resourceFromOtherRequest', CASE WHEN ${sql.raw(resourceFromOtherRequestSql("p"))} OR ${sql.raw(envelopeDiffersFromChallengeSql("p"))} THEN 'true'::jsonb END,
             'asyncDelivered', CASE WHEN ${sql.raw(asyncMetaDeliveredSql())} THEN 'true'::jsonb END,
             ${sql.raw(asyncFinalMetaPairsSql())})) END AS request_meta,
           amount_units, p.payer, left(p.auth_nonce, 80) AS auth_nonce,
           CASE WHEN status = 'settle_failed' AND tx_hash IS NOT NULL THEN
             (settlement_verified IS TRUE OR EXISTS (SELECT 1 FROM settlements s WHERE s.tx_hash IN (p.tx_hash, lower(p.tx_hash))))
           END AS settlement_confirmed,
           CASE WHEN jsonb_typeof(raw_response_meta) = 'object' THEN raw_response_meta->'answerCheck' END AS answer_check`;

/**
 * 2026-12-16: 購入を読む出品の id の集合。1 つでも、同じ resource_id の兄弟（pay_to・network が同じ・
 * seller-facts の purchaseEndpointIds）でもよい。空なら何も当たらない。
 */
export type PurchaseEndpointIds = string | readonly string[];

/** `<column> IN (...)` の SQL。id は uuid に直す（列の索引を使う）。 */
export function endpointIdInSql(column: SQL, ids: PurchaseEndpointIds): SQL {
  const list = typeof ids === "string" ? [ids] : [...new Set(ids)];
  if (list.length === 0) return sql`false`;
  return sql`${column} IN (${sql.join(
    list.map((id) => sql`${id}::uuid`),
    sql`, `,
  )})`;
}

/**
 * 2026-12-16: 兄弟の集合で読むときだけ endpoint_id を足す（どの行が兄弟の購入かを purchaseInputFromL1WindowRow が見分ける）。
 * 1 出品で読むときの行の形は変えない（l1-window-purchases-parity.pg.test.ts の旧 SELECT と同じ）。
 */
function purchaseColumnsFor(ids: PurchaseEndpointIds): SQL {
  const many = typeof ids !== "string" && new Set(ids).size > 1;
  return many ? sql`p.endpoint_id::text AS endpoint_id, ${PURCHASE_INPUT_COLUMNS}` : PURCHASE_INPUT_COLUMNS;
}

function rowsFrom(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

type ListingNetworkPayTo = string | SQL;

/** 例のクエリ経路: 購入行の pay_to が出品と同じときだけ数える（EVM は大小無視）。無ければ数えない。 */
export function purchasePayToMatchesListingSql(alias: string, listingPayTo: ListingNetworkPayTo): SQL {
  return sql`${sql.raw(alias)}.pay_to IS NOT NULL AND (CASE WHEN ${sql.raw(alias)}.pay_to ~* '^0x' THEN lower(${sql.raw(alias)}.pay_to) ELSE ${sql.raw(alias)}.pay_to END)
    = (CASE WHEN ${listingPayTo} ~* '^0x' THEN lower(${listingPayTo}) ELSE ${listingPayTo} END)`;
}

/** 購入行の network と pay_to が、この掲載の network と pay_to と同じときだけ（2026-12-25・別チェーンの掲載に記録された購入）。 */
export function purchaseNetworkPayToMatchesListingSql(
  alias: string,
  listingNetwork: ListingNetworkPayTo,
  listingPayTo: ListingNetworkPayTo,
): SQL {
  return sql`${sql.raw(alias)}.network = ${listingNetwork} AND ${purchasePayToMatchesListingSql(alias, listingPayTo)}`;
}

/**
 * 別チェーンの掲載に記録された行のうち、この掲載の network・pay_to に合う届いた購入で、見せてよいものだけ。
 * 兄弟の EXISTS・並びの max・purchaseSiblingRowScopeSql・窓の UNION が同じ物を使う。
 */
export function crossListingDeliveredVisiblePurchaseSql(
  alias: string,
  listingNetwork: ListingNetworkPayTo,
  listingPayTo: ListingNetworkPayTo,
): SQL {
  return sql`(${purchaseNetworkPayToMatchesListingSql(alias, listingNetwork, listingPayTo)}
    AND ${sql.raw(deliveredPredicate(alias))}
    AND ${sql.raw(publicPurchaseVisible(alias))})`;
}

/**
 * L1 購入行を読む掲載の範囲（2026-12-16 の兄弟・2026-12-21 の例クエリ・2026-12-25 の別チェーンの掲載）。
 * purchaseRowEndpointScopeSql / fetchL1WindowPurchaseRows / fetchLastDeliveredPurchaseRow / seller-facts の 5 か所が同じ物を使う。
 */
export type L1PurchaseEndpointScope = {
  ownEndpointId: string;
  /** 同じ resource_id・掲載と同じ network と pay_to */
  resourceIdSiblingIds: readonly string[];
  /** 同じ resource_id・掲載と違う network。行は掲載の network と pay_to に合う配達だけ */
  crossNetworkSiblingIds: readonly string[];
  exampleQuerySiblingIds: readonly string[];
  listingNetwork: string | null;
  listingPayTo: string | null;
};

/** この出品自身の行と、兄弟・別チェーン・例クエリの行（OR）。 */
export function purchaseRowEndpointScopeSql(alias: string, scope: L1PurchaseEndpointScope): SQL {
  const parts: SQL[] = [
    sql`${sql.raw(alias)}.endpoint_id = ${scope.ownEndpointId}::uuid`,
    purchaseSiblingRowScopeSql(alias, scope),
  ];
  if (scope.exampleQuerySiblingIds.length > 0) {
    parts.push(endpointIdInSql(sql.raw(`${alias}.endpoint_id`), scope.exampleQuerySiblingIds));
  }
  return sql`(${sql.join(parts, sql` OR `)})`;
}

/** 兄弟と別チェーンの掲載だけ（自身・例クエリは含めない）。L2 の窓の外の読み用。 */
export function purchaseSiblingRowScopeSql(alias: string, scope: L1PurchaseEndpointScope): SQL {
  const parts: SQL[] = [];
  if (scope.resourceIdSiblingIds.length > 0) {
    parts.push(
      sql`(${endpointIdInSql(sql.raw(`${alias}.endpoint_id`), scope.resourceIdSiblingIds)} AND ${sql.raw(deliveredPredicate(alias))})`,
    );
  }
  if (
    scope.crossNetworkSiblingIds.length > 0 &&
    typeof scope.listingNetwork === "string" &&
    scope.listingNetwork !== "" &&
    typeof scope.listingPayTo === "string" &&
    scope.listingPayTo !== ""
  ) {
    parts.push(
      sql`(${endpointIdInSql(sql.raw(`${alias}.endpoint_id`), scope.crossNetworkSiblingIds)} AND ${crossListingDeliveredVisiblePurchaseSql(alias, scope.listingNetwork, scope.listingPayTo)})`,
    );
  }
  if (parts.length === 0) return sql`false`;
  return sql`(${sql.join(parts, sql` OR `)})`;
}

export async function fetchL1WindowPurchaseRows(
  db: Db,
  endpointIds: PurchaseEndpointIds,
  opts: {
    /**
     * 2026-12-16: 兄弟の集合で読むとき、この id 以外（兄弟）の行は配達（deliveredPredicate）だけを読む
     * （兄弟は「良い方の材料」だけ・seller-facts loadSellerFacts）。この出品の行と兄弟の配達は**別々に** 200 行で切ってから
     * 合わせる（合わせてから切ると、兄弟の配達が多いときにこの出品の新しい失敗が押し出される・2026-12-16 監査 H1）。
     * この出品の行の読める件数は、兄弟を読まないときと同じ 200。
     */
    siblingsDeliveredOnlyFor?: string;
    /**
     * 2026-12-21: 宣言した例のクエリの売り手測り直し。この id の行は配達に限らず読む
     * （失敗も元の出品へ届ける）。同じ resource_id の兄弟は今までどおり配達だけ。
     */
    siblingsIncludeFailuresIds?: readonly string[];
    /** 例のクエリの依頼行を読むとき、購入行 pay_to がこの出品 pay_to と一致する行だけ。 */
    exampleQueryListingPayTo?: string | null;
    /** 同じ resource・同じ network の兄弟（従来）。未指定時は endpointIds から own 以外をここに入れる。 */
    resourceIdSiblingIds?: readonly string[];
    /** 別チェーンの掲載。配達かつ購入の network/pay_to が出品と一致する行だけ。 */
    crossNetworkSiblingIds?: readonly string[];
    listingNetwork?: string | null;
    listingPayTo?: string | null;
  } = {},
): Promise<Record<string, unknown>[]> {
  const ids = typeof endpointIds === "string" ? [endpointIds] : [...new Set(endpointIds)];
  const own = opts.siblingsDeliveredOnlyFor;
  if (ids.length > 1 && own) {
    const includeFailures = new Set((opts.siblingsIncludeFailuresIds ?? []).filter((id) => id !== own));
    const resourceSiblings = new Set(opts.resourceIdSiblingIds ?? ids.filter((id) => id !== own && !includeFailures.has(id)));
    const crossNetwork = new Set((opts.crossNetworkSiblingIds ?? []).filter((id) => id !== own && !includeFailures.has(id)));
    const siblings = [...resourceSiblings];
    const failureSiblings = ids.filter((id) => includeFailures.has(id));
    const cols = purchaseColumnsFor(endpointIds);
    const siblingSelect =
      siblings.length === 0
        ? sql``
        : sql`
        UNION ALL
        (SELECT ${cols}, p.attempted_at AS ord_at, p.id AS ord_id
         FROM x402_l1_purchases p WHERE ${endpointIdInSql(sql`p.endpoint_id`, siblings)} AND ${sql.raw(deliveredPredicate("p"))}
           AND p.attempted_at > now() - ${WINDOW_INTERVAL}
           AND ${sql.raw(publicPurchaseVisible("p"))}
         ORDER BY p.attempted_at DESC, p.id DESC LIMIT ${L1_WINDOW_PURCHASE_LIMIT})`;
    const crossNetworkSelect =
      crossNetwork.size === 0 ||
      typeof opts.listingNetwork !== "string" ||
      opts.listingNetwork === "" ||
      typeof opts.listingPayTo !== "string" ||
      opts.listingPayTo === ""
        ? sql``
        : sql`
        UNION ALL
        (SELECT ${cols}, p.attempted_at AS ord_at, p.id AS ord_id
         FROM x402_l1_purchases p WHERE ${endpointIdInSql(sql`p.endpoint_id`, [...crossNetwork])}
           AND ${crossListingDeliveredVisiblePurchaseSql("p", opts.listingNetwork, opts.listingPayTo)}
           AND ${sql.raw(publicPurchaseVisible("p"))}
           AND p.attempted_at > now() - ${WINDOW_INTERVAL}
         ORDER BY p.attempted_at DESC, p.id DESC LIMIT ${L1_WINDOW_PURCHASE_LIMIT})`;
    const listingPayTo =
      failureSiblings.length > 0 && typeof opts.exampleQueryListingPayTo === "string" && opts.exampleQueryListingPayTo !== ""
        ? opts.exampleQueryListingPayTo
        : null;
    const failureSelect =
      failureSiblings.length === 0 || listingPayTo === null
        ? sql``
        : sql`
        UNION ALL
        (SELECT ${cols}, p.attempted_at AS ord_at, p.id AS ord_id
         FROM x402_l1_purchases p WHERE ${endpointIdInSql(sql`p.endpoint_id`, failureSiblings)}
           AND ${purchasePayToMatchesListingSql("p", listingPayTo)}
           AND p.attempted_at > now() - ${WINDOW_INTERVAL}
           AND ${sql.raw(publicPurchaseVisible("p"))}
         ORDER BY p.attempted_at DESC, p.id DESC LIMIT ${L1_WINDOW_PURCHASE_LIMIT})`;
    const rows = rowsFrom(
      await db.execute(sql`
      SELECT * FROM (
        (SELECT ${cols}, p.attempted_at AS ord_at, p.id AS ord_id
         FROM x402_l1_purchases p WHERE p.endpoint_id = ${own}::uuid AND p.attempted_at > now() - ${WINDOW_INTERVAL}
           AND ${sql.raw(publicPurchaseVisible("p"))}
         ORDER BY p.attempted_at DESC, p.id DESC LIMIT ${L1_WINDOW_PURCHASE_LIMIT})
        ${siblingSelect}
        ${crossNetworkSelect}
        ${failureSelect}
      ) u
      ORDER BY u.ord_at DESC, u.ord_id DESC
    `),
    );
    return rows.map(({ ord_at: _a, ord_id: _b, ...r }) => r);
  }
  return rowsFrom(
    await db.execute(sql`
    SELECT ${purchaseColumnsFor(endpointIds)}
    FROM x402_l1_purchases p WHERE ${endpointIdInSql(sql`p.endpoint_id`, endpointIds)} AND attempted_at > now() - ${WINDOW_INTERVAL}
      AND ${sql.raw(publicPurchaseVisible("p"))}
    ORDER BY attempted_at DESC, id DESC LIMIT ${L1_WINDOW_PURCHASE_LIMIT}
  `),
  );
}

/**
 * 2026-11-02.2: 全履歴の最後の配達 1 行（L2 を読む材料・seller-facts l2NeedsDeliveryOutsideWindow のときだけ呼ぶ）。
 * 述語は L2 を読める配達（deliveredHttpOnlyPredicate・2026-12-08: 取りに行って届いた 202 は本文が受付なので L2 の材料にしない）。
 * 2026-12-09.1: 取りに行って届き、結果の本文に L2 を当てた 202（raw_response_meta.l2 がある）は読む（seller-facts isL2ReadableDelivery と同じ）。
 * 無ければ null。
 */
export async function fetchLastDeliveredPurchaseRow(
  db: Db,
  endpointIds: PurchaseEndpointIds,
  scope?: L1PurchaseEndpointScope,
): Promise<Record<string, unknown> | null> {
  const siblingScope = scope && typeof endpointIds !== "string";
  const endpointWhere = siblingScope
    ? purchaseSiblingRowScopeSql("p", scope)
    : endpointIdInSql(sql`p.endpoint_id`, endpointIds);
  const cols = siblingScope
    ? sql`p.endpoint_id::text AS endpoint_id, ${PURCHASE_INPUT_COLUMNS}`
    : purchaseColumnsFor(endpointIds);
  const rows = rowsFrom(
    await db.execute(sql`
    SELECT ${cols}
    FROM x402_l1_purchases p WHERE ${endpointWhere}
      AND (${sql.raw(deliveredHttpOnlyPredicate())}
           OR (${sql.raw(asyncResultDeliveredPredicate())} AND jsonb_typeof(raw_response_meta->'l2') = 'object'
               AND coalesce(raw_response_meta->'l2'->>'reason', '') <> 'async_result_shape_unverified'))
      AND ${sql.raw(publicPurchaseVisible("p"))}
    ORDER BY attempted_at DESC, id DESC LIMIT 1
  `),
  );
  return rows[0] ?? null;
}

/** フィード用: 複数出品の窓内 200 行（endpoint_id 付き・分類列付き・1 本の JOIN）。 */
export function l1WindowPurchasesFeedJoinSql(activeEpSubquery: SQL, windowDays: number = L1_WINDOW_DAYS): SQL {
  const windowInterval = sql`(${windowDays} * interval '1 day')`;
  return sql`
    SELECT w.endpoint_id::text AS endpoint_id,
           w.attempted_at::text AS attempted_at, w.status, w.latency_ms, w.http_status_paid, w.payload_non_empty,
           w.l2_schema, w.tx_hash, w.network,
           to_char(w.attempted_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS attempted_at_utc,
           CASE WHEN jsonb_typeof(w.raw_response_meta) = 'object' THEN left(w.raw_response_meta->>'contentType', 60) END AS content_type,
           w.raw_response_meta->'l2' AS l2_detail, w.live_output_node, w.live_output_example,
           CASE WHEN w.l2_schema = 'mismatch' AND jsonb_typeof(w.raw_response_meta) = 'object' THEN left(w.raw_response_meta->>'bodyHead', 500) END AS body_head,
           CASE WHEN jsonb_typeof(w.raw_response_meta) = 'object' THEN jsonb_strip_nulls(jsonb_build_object(
             'requestBody', CASE WHEN w.raw_response_meta ? 'requestBody' THEN
               CASE WHEN jsonb_typeof(w.raw_response_meta->'requestBody') = 'string' THEN to_jsonb(left(w.raw_response_meta->>'requestBody', 16)) ELSE 'true'::jsonb END END,
             'requestQuery', w.raw_response_meta->'requestQuery',
             'bodyHead', CASE WHEN w.status = 'settled' AND w.http_status_paid IN (400, 422) THEN left(w.raw_response_meta->>'bodyHead', 500) END,
             'resourceFromOtherRequest', w.meta_min->'resourceFromOtherRequest',
             'asyncDelivered', CASE WHEN ${sql.raw(asyncMetaDeliveredSql("w"))} THEN 'true'::jsonb END,
             ${sql.raw(asyncFinalMetaPairsSql("w"))})) END AS request_meta,
           w.amount_units, w.payer, w.pay_to, w.asset,
           (w.auth_nonce IS NOT NULL AND w.auth_nonce <> '') AS has_nonce,
           CASE WHEN w.status = 'settle_failed' AND w.tx_hash IS NOT NULL THEN
             (w.settlement_verified IS TRUE OR EXISTS (SELECT 1 FROM settlements s WHERE s.tx_hash IN (w.tx_hash, lower(w.tx_hash))))
           END AS settlement_confirmed,
           w.method, w.schema_min, w.declared_input, w.meta_min, w.unpaid_status, w.selection, w.settlement_verify_reason,
           w.settlement_verified_at, w.listing_max_timeout, w.declares_headers, w.path_template, w.challenge_min,
           w.declared_amount, w.declared_pay_to, w.has_auth_nonce, w.paid_content_type, w.receipt_present, w.receipt_success,
           w.receipt_error_reason, w.example_input
    FROM (
      SELECT pu.endpoint_id, pu.attempted_at, pu.status, pu.latency_ms, pu.http_status_paid, pu.payload_non_empty,
             pu.l2_schema, pu.tx_hash, pu.network, pu.amount_units,
             pu.payer, pu.pay_to, pu.asset, pu.auth_nonce,
             pu.settlement_verified, pu.raw_response_meta, pu.raw_settlement,
             ${sql.raw(liveOutputNodeSql("pu."))} AS live_output_node,
             CASE WHEN pu.l2_schema = 'mismatch' THEN pu.challenge_402 #> '{document,extensions,bazaar,info,output,example}' END AS live_output_example,
             pu.blind_until, -- asyncFinalMetaPairsSql("w") が盲検の行に印を付けないために読む
             ${feedL1WindowClassifyColumnsSql},
             row_number() OVER (PARTITION BY pu.endpoint_id ORDER BY pu.attempted_at DESC, pu.id DESC) AS rn
      FROM x402_l1_purchases pu
      INNER JOIN (${activeEpSubquery}) ep ON ep.id = pu.endpoint_id
      INNER JOIN x402_endpoints e ON e.id = pu.endpoint_id
      WHERE pu.attempted_at > now() - ${windowInterval}
        AND ${sql.raw(publicPurchaseVisible("pu"))}
    ) w
    WHERE w.rn <= ${L1_WINDOW_PURCHASE_LIMIT}
  `;
}

/** 90 日フィード用: endpoint × 払った網ごとに窓内の最後の届いた購入 1 行（200 行上限なし）。 */
export function l1WindowPurchasesFeed90DistinctSql(activeEpSubquery: SQL, windowDays: number): SQL {
  const windowInterval = sql`(${windowDays} * interval '1 day')`;
  return sql`
    SELECT w.endpoint_id::text AS endpoint_id,
           w.attempted_at::text AS attempted_at, w.status, w.latency_ms, w.http_status_paid, w.payload_non_empty,
           w.l2_schema, w.tx_hash, w.network,
           to_char(w.attempted_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS attempted_at_utc,
           CASE WHEN jsonb_typeof(w.raw_response_meta) = 'object' THEN left(w.raw_response_meta->>'contentType', 60) END AS content_type,
           w.raw_response_meta->'l2' AS l2_detail, w.live_output_node, w.live_output_example,
           CASE WHEN w.l2_schema = 'mismatch' AND jsonb_typeof(w.raw_response_meta) = 'object' THEN left(w.raw_response_meta->>'bodyHead', 500) END AS body_head,
           CASE WHEN jsonb_typeof(w.raw_response_meta) = 'object' THEN jsonb_strip_nulls(jsonb_build_object(
             'requestBody', CASE WHEN w.raw_response_meta ? 'requestBody' THEN
               CASE WHEN jsonb_typeof(w.raw_response_meta->'requestBody') = 'string' THEN to_jsonb(left(w.raw_response_meta->>'requestBody', 16)) ELSE 'true'::jsonb END END,
             'requestQuery', w.raw_response_meta->'requestQuery',
             'bodyHead', CASE WHEN w.status = 'settled' AND w.http_status_paid IN (400, 422) THEN left(w.raw_response_meta->>'bodyHead', 500) END,
             'resourceFromOtherRequest', w.meta_min->'resourceFromOtherRequest',
             'asyncDelivered', CASE WHEN ${sql.raw(asyncMetaDeliveredSql("w"))} THEN 'true'::jsonb END,
             ${sql.raw(asyncFinalMetaPairsSql("w"))})) END AS request_meta,
           w.amount_units, w.payer, w.pay_to, w.asset,
           (w.auth_nonce IS NOT NULL AND w.auth_nonce <> '') AS has_nonce,
           CASE WHEN w.status = 'settle_failed' AND w.tx_hash IS NOT NULL THEN
             (w.settlement_verified IS TRUE OR EXISTS (SELECT 1 FROM settlements s WHERE s.tx_hash IN (w.tx_hash, lower(w.tx_hash))))
           END AS settlement_confirmed,
           w.method, w.schema_min, w.declared_input, w.meta_min, w.unpaid_status, w.selection, w.settlement_verify_reason,
           w.settlement_verified_at, w.listing_max_timeout, w.declares_headers, w.path_template, w.challenge_min,
           w.declared_amount, w.declared_pay_to, w.has_auth_nonce, w.paid_content_type, w.receipt_present, w.receipt_success,
           w.receipt_error_reason, w.example_input
    FROM (
      SELECT pu.endpoint_id, pu.attempted_at, pu.status, pu.latency_ms, pu.http_status_paid, pu.payload_non_empty,
             pu.l2_schema, pu.tx_hash, pu.network, pu.amount_units,
             pu.payer, pu.pay_to, pu.asset, pu.auth_nonce,
             pu.settlement_verified, pu.raw_response_meta, pu.raw_settlement,
             ${sql.raw(liveOutputNodeSql("pu."))} AS live_output_node,
             CASE WHEN pu.l2_schema = 'mismatch' THEN pu.challenge_402 #> '{document,extensions,bazaar,info,output,example}' END AS live_output_example,
             pu.blind_until,
             ${feedL1WindowClassifyColumnsSql}
      FROM (
        SELECT DISTINCT ON (pu.endpoint_id, pu.network) pu.id
        FROM x402_l1_purchases pu
        INNER JOIN (${activeEpSubquery}) ep ON ep.id = pu.endpoint_id
        WHERE pu.attempted_at > now() - ${windowInterval}
          AND ${sql.raw(deliveredPredicate("pu"))}
          AND ${sql.raw(publicPurchaseVisible("pu"))}
        ORDER BY pu.endpoint_id, pu.network, pu.attempted_at DESC, pu.tx_hash DESC
      ) latest
      INNER JOIN x402_l1_purchases pu ON pu.id = latest.id
      INNER JOIN x402_endpoints e ON e.id = pu.endpoint_id
    ) w
  `;
}
