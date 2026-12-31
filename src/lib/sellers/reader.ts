// ============================================================
// /sellers の読み取り（読むだけ。支払い・プローブ・書き込みをしない）。
//
// 1 回の頁の描画で走る問い合わせは軽いものに限る（鍵なしの公開面・Vercel に支出上限を置いていない）:
//   readSellerBoard   2 本。本番 READ ONLY の EXPLAIN ANALYZE（2026-09-28）で 37 ms と 88 ms。
//   readSellerDetail  3 本。1 ホストの出品と、その Base の購入行（出品ごとに新しい 5 行まで）と、
//                     Base 以外の最新の購入行（「未購入」と書かないため）。cached.ts が listings を切り詰める。
//   readSellerDetailListingsSlice  ページ送りがキャッシュより先のとき 5 本（並びの鍵を全件・その頁の出品詳細）。
//   readSellerDetailsBatch  評判索引用。最大 150 ホストを固定本数の問い合わせで読む（ホストごとに readSellerDetail を繰り返さない）。
//   readPurchasedHosts      1 本。購入行のある host の集合（Base の出品が無い host を 404 にしないための関門）。
//   readSellerHostListed    1 本。来訪の計器が、その host だけを見る（Base の active 出品か、公開の購入行）。
//   readSellerOtherChains   1 本。1 ホストの出品ごとの最新の購入行（チェーンを問わない）。
//   readSellerFailureDays   1 本（2026-09-29 第4巡）。seller の側の候補が最新・表示中にある出品だけ、その出品の
//                           署名済みの行を全部読み、候補の失敗の UTC の日付を返す（2 回確定の材料）。
//   readRecordSides         1 本（同）。記録頁とバッジ用。1 出品の購入行を全部読んで同じ語で分類する。
//   readRecordSidesForEndpoints 1 本（2026-12-16）。判定用。同じ resource_id の兄弟の出品の集合で同じ読みをする。
//   readSellerExport        3 本（2026-09-29 監査 5 周目）。/api/v1/sellers/export.csv 用。board と同じ形の問い合わせ。
// 頁はさらに cached.ts（Data Cache・PUBLIC_READ_REVALIDATE 秒）を通して読む。
// ============================================================
import { sql } from "drizzle-orm";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { getDb } from "@/lib/db/client";
import { isCensusEnabled } from "@/lib/observatory/budget";
import { RETEST_SELLERS_SQL } from "@/lib/observatory/retest-sellers-sql";
import {
  buildSellerBoard,
  buildSellerDetail,
  buildSellerOtherChains,
  EARLIER_ROWS_SHOWN,
  type LatestRow,
  type OtherChainAttempt,
  type RetestQueue,
  type SellerBoard,
  type SellerDetail,
  type SellerEndpointFacts,
  type SellerListing,
  type SellerOtherChains,
  buildRecordSides,
  type RecordSides,
} from "./board";
import { EXAMPLE_DOMAIN_PATTERN, SIGNED_ROW_STATUSES, sellerCandidateDay, type ChallengeAcceptSummary, type SellerRowFacts } from "./fix-modes";
import { PATH_TEMPLATE_PG_REGEX } from "@/lib/observatory/path-template";
import { dynamicPriorityIdsSql } from "@/lib/observatory/l1-priority";
import { COOLDOWN_STATUSES, NON_SETTLING_COOLDOWN_STREAK, type NextBuyFacts } from "./next-buy";
import { buildSellerExportRows, type SellerExportRow, type SellerListingRef } from "./export";
import { BASE_NETWORKS, sellerHostEqIndexed, sellerHostResourceKeyWhere, sellerHostSql } from "./host";
import { networkFilterIds } from "@/lib/observatory/chains";
import {
  answeredHttpPredicate,
  asyncMetaDeliveredSql,
  asyncFinalMetaPairsSql,
  asyncResultDeliveredPredicate,
  deliveredPredicate,
  heldReasonSql,
  settledResultUnseenPredicate,
} from "@/lib/observatory/delivery";
import { envelopeDiffersFromChallengeSql } from "@/lib/observatory/envelope-mismatch-sql";
import { resourceFromOtherRequestSql } from "@/lib/sellers/payment-shape-classification";
import {
  MIN_CONSECUTIVE_FAILS_TO_PUBLISH,
  NONSETTLED_PAID_ATTEMPT_STATUSES,
  parseProbeVerdicts,
  publicProbeWord,
} from "@/lib/observatory/l0-verdict";

type Db = NonNullable<ReturnType<typeof getDb>>;

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

const HOST_SQL = sellerHostSql(sql`e.resource_key`);
/** `HOST_SQL = host` と同じ行を pattern 索引で絞る（2026-12-22 P1・host.ts の sellerHostEqIndexed）。 */
const HOST_EQ = (host: string) => sellerHostEqIndexed(sql`e.resource_key`, host);
const [BASE_A, BASE_B] = BASE_NETWORKS;

/**
 * 共有の判定（request-body.ts の bodyNotSentOnOurSide・request-query.ts の queryNotSentOnOurSide）が読む
 * 部分だけを DB で間引いて返す。スキーマは body がオブジェクトか（中身は捨てる）と queryParams.required、
 * メタは requestBody の有無と requestQuery の値。売り手の書いたスキーマ全体をキャッシュに載せない。
 * 宣言の要約（declared_input・2026-09-29）は `{query, body}` の 2 語だけなのでそのまま読む。
 */
const SCHEMA_MIN = sql.raw(`CASE WHEN jsonb_typeof(e.declared_schema) = 'object' THEN jsonb_build_object('properties', jsonb_build_object('input', jsonb_build_object('properties', jsonb_strip_nulls(jsonb_build_object(
    'body', CASE WHEN jsonb_typeof(e.declared_schema #> '{properties,input,properties,body}') = 'object' THEN '{}'::jsonb END,
    'queryParams', CASE WHEN jsonb_typeof(e.declared_schema #> '{properties,input,properties,queryParams}') = 'object'
                        THEN jsonb_strip_nulls(jsonb_build_object('required', e.declared_schema #> '{properties,input,properties,queryParams,required}')) END))))) END`);
/** 配達フィード・loadSellerFacts 以外が宣言の input 部分だけ読むときの SQL（reader.ts SCHEMA_MIN と同じ）。 */
export const listingDeclaredSchemaMinSql = SCHEMA_MIN;
// 2026-09-29 第2巡: requestBody は有無だけでなく値（declared / empty / none）も読む（(d) の根拠）。値は runner が書く短い語。
// 2026-10-19: paidTimeoutMs は支払い付き要求で張った待ち（ミリ秒）。無い行は分類が 20 秒とみなす。
// 2026-12-08: asyncDelivered は 202 の結果を後で取りに行って届いたと確かめた印（async-result-follow.ts・delivery.ts isDelivered）。
// 2026-12-09.1: asyncFinal・asyncFinalAt は追いかけて final の failed と確かめた印とその時刻（delivery.ts asyncFinalMetaPairsSql・fix-modes.ts）。
const META_MIN = sql.raw(`CASE WHEN jsonb_typeof(pu.raw_response_meta) = 'object' THEN jsonb_strip_nulls(jsonb_build_object(
    'requestBody', CASE WHEN pu.raw_response_meta ? 'requestBody' THEN
      CASE WHEN jsonb_typeof(pu.raw_response_meta->'requestBody') = 'string' THEN to_jsonb(left(pu.raw_response_meta->>'requestBody', 16)) ELSE 'true'::jsonb END END,
    'requestQuery', CASE WHEN jsonb_typeof(pu.raw_response_meta->'requestQuery') = 'string' THEN to_jsonb(left(pu.raw_response_meta->>'requestQuery', 16)) END,
    'paidTimeoutMs', CASE WHEN (pu.raw_response_meta->>'paidTimeoutMs') ~ '^[0-9]{1,7}$' THEN to_jsonb((pu.raw_response_meta->>'paidTimeoutMs')::int) END,
    'bodyHead', CASE WHEN pu.status = 'settled' AND pu.http_status_paid IN (400, 422) THEN left(pu.raw_response_meta->>'bodyHead', 500) END,
    'resourceFromOtherRequest', CASE WHEN ${resourceFromOtherRequestSql("pu")} OR ${envelopeDiffersFromChallengeSql("pu")} THEN 'true'::jsonb END,
    'asyncDelivered', CASE WHEN ${asyncMetaDeliveredSql("pu")} THEN 'true'::jsonb END,
    ${asyncFinalMetaPairsSql("pu")})) END`);

/**
 * 2026-09-29 第2巡: 出品の宣言のうち (d)(e) の根拠に要るものだけを DB で間引く。
 *   listing_max_timeout  raw_accepts のうち行の pay_to と同じ accept の maxTimeoutSeconds の最大値（無ければ null）
 *   declares_headers     スキーマが要求ヘッダを名前で宣言している（properties か required が空でない）
 *   path_template        URL に未置換のパスパラメータがある（path-template.ts の PATH_TEMPLATE_PG_REGEX）
 * 署名前に止まった行（phase select）の 402 の accept は要点だけ（先頭 4 件・文字列は短く切る）。
 */
const LISTING_MAX_TIMEOUT = sql.raw(`(SELECT max((a->>'maxTimeoutSeconds')::int)
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(e.raw_accepts) = 'array' THEN e.raw_accepts ELSE '[]'::jsonb END) a
      WHERE jsonb_typeof(a) = 'object' AND (a->>'maxTimeoutSeconds') ~ '^[0-9]{1,7}$'
        AND lower(coalesce(a->>'payTo', '')) = lower(coalesce(pu.pay_to, '')))`);
const DECLARES_HEADERS = sql.raw(`(coalesce(jsonb_typeof(e.declared_schema #> '{properties,input,properties,headers,properties}') = 'object'
        AND e.declared_schema #> '{properties,input,properties,headers,properties}' <> '{}'::jsonb, false)
      OR coalesce(jsonb_typeof(e.declared_schema #> '{properties,input,properties,headers,required}') = 'array'
        AND jsonb_array_length(e.declared_schema #> '{properties,input,properties,headers,required}') > 0, false))`);
const PATH_TEMPLATE = sql.raw(`(split_part(e.resource_url, '?', 1) ~* '${PATH_TEMPLATE_PG_REGEX.replace(/'/g, "''")}')`);
const CHALLENGE_MIN = sql.raw(`CASE WHEN jsonb_typeof(pu.raw_response_meta->'challengeAccepts') = 'array' THEN (
      SELECT jsonb_agg(jsonb_build_object(
        'scheme', left(a->>'scheme', 24), 'network', left(a->>'network', 40),
        'amount', left(coalesce(a->>'amount', a->>'maxAmountRequired'), 30), 'asset', left(a->>'asset', 100),
        'payTo', left(a->>'payTo', 100),
        'maxTimeoutSeconds', CASE WHEN (a->>'maxTimeoutSeconds') ~ '^[0-9]{1,7}$' THEN (a->>'maxTimeoutSeconds')::int END))
      FROM (SELECT a FROM jsonb_array_elements(pu.raw_response_meta->'challengeAccepts') a WHERE jsonb_typeof(a) = 'object' LIMIT 4) x) END`);

/**
 * 2026-09-29 監査 6 周目（中）: 出品の宣言の入力に、値の全体が例示用のドメインの文字列があるか（fix-modes.ts の
 * EXAMPLE_DOMAIN_PATTERN・JS と同じ文字列を Postgres の ~* に渡す）。見るのはカタログのスキーマの input の下
 * （見本値・既定値）と、raw_accepts の input の下（v1 の outputSchema.input の見本値）と、出品の URL。値そのものは返さない。
 */
const EXAMPLE_INPUT = sql`(
    EXISTS (SELECT 1 FROM jsonb_path_query(coalesce(e.declared_schema #> '{properties,input}', 'null'::jsonb), 'strict $.**') v
            WHERE jsonb_typeof(v) = 'string' AND length(v #>> '{}') <= 2048 AND (v #>> '{}') ~* ${EXAMPLE_DOMAIN_PATTERN})
    OR EXISTS (SELECT 1 FROM jsonb_path_query(CASE WHEN jsonb_typeof(e.raw_accepts) = 'array' THEN e.raw_accepts ELSE 'null'::jsonb END, 'strict $.**.input.**') v
            WHERE jsonb_typeof(v) = 'string' AND length(v #>> '{}') <= 2048 AND (v #>> '{}') ~* ${EXAMPLE_DOMAIN_PATTERN})
    OR EXISTS (SELECT 1 FROM regexp_split_to_table(coalesce(substring(e.resource_url from '[?]([^#]*)'), ''), '&') q
            WHERE (split_part(q, '=', 2)) ~* ${EXAMPLE_DOMAIN_PATTERN}))`;

/** 列の共通部分: 分類に要る事実だけ（本文・応答の中身は読まない）。example_input を除く（下の ROW_COLUMNS が足す）。 */
const ROW_COLUMNS_BASE = sql`
  pu.id::text AS id,
  pu.endpoint_id::text AS endpoint_id,
  pu.status,
  pu.http_status_paid,
  pu.tx_hash,
  to_char(pu.attempted_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS attempted_at,
  pu.network,
  e.method,
  ${SCHEMA_MIN} AS schema_min,
  e.declared_input AS declared_input,
  ${META_MIN} AS meta_min,
  CASE WHEN jsonb_typeof(pu.raw_response_meta) = 'object' AND (pu.raw_response_meta->>'status') ~ '^[0-9]{3}$'
       THEN (pu.raw_response_meta->>'status')::int END AS unpaid_status,
  CASE WHEN jsonb_typeof(pu.raw_response_meta) = 'object' THEN pu.raw_response_meta->>'selection' END AS selection,
  pu.settlement_verify_reason,
  to_char(pu.settlement_verified_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS settlement_verified_at,
  pu.amount_units, pu.pay_to, pu.asset, pu.payer,
  ${LISTING_MAX_TIMEOUT} AS listing_max_timeout,
  ${DECLARES_HEADERS} AS declares_headers,
  ${PATH_TEMPLATE} AS path_template,
  ${CHALLENGE_MIN} AS challenge_min,
  CASE WHEN jsonb_typeof(pu.raw_response_meta) = 'object' THEN left(pu.raw_response_meta->>'declaredAmount', 30) END AS declared_amount,
  CASE WHEN jsonb_typeof(pu.raw_response_meta) = 'object' THEN left(pu.raw_response_meta->>'declaredPayTo', 100) END AS declared_pay_to,
  left(pu.auth_nonce, 80) AS auth_nonce,
  (pu.auth_nonce IS NOT NULL AND pu.auth_nonce <> '') AS has_auth_nonce,
  CASE WHEN jsonb_typeof(pu.raw_response_meta) = 'object' AND pu.raw_response_meta->>'phase' = 'paid'
       THEN left(pu.raw_response_meta->>'contentType', 60) END AS paid_content_type,
  coalesce(jsonb_typeof(pu.raw_settlement) = 'object', false) AS receipt_present,
  CASE WHEN jsonb_typeof(pu.raw_settlement->'success') = 'boolean' THEN (pu.raw_settlement->>'success')::boolean END AS receipt_success,
  CASE WHEN jsonb_typeof(pu.raw_settlement) = 'object' THEN left(pu.raw_settlement->>'errorReason', 60) END AS receipt_error_reason,
  pu.payload_non_empty,
  CASE WHEN pu.status = 'settle_failed' AND pu.tx_hash IS NOT NULL THEN
    (pu.settlement_verified IS TRUE OR EXISTS (SELECT 1 FROM settlements s WHERE s.tx_hash IN (pu.tx_hash, lower(pu.tx_hash))))
  END AS settlement_confirmed`;

/** 行の列（ROW_COLUMNS_BASE と example_input）。行の少ない問い合わせ用。 */
const ROW_COLUMNS = sql`${ROW_COLUMNS_BASE},
  ${EXAMPLE_INPUT} AS example_input`;
export const sellerRowColumnsSql = ROW_COLUMNS;

/** 配達フィードの L1 窓 JOIN 用: 分類に要る列（endpoint e と pu の JOIN 前提）。 */
export const feedL1WindowClassifyColumnsSql = sql`
  coalesce(e.method, 'GET') AS method,
  ${SCHEMA_MIN} AS schema_min,
  e.declared_input AS declared_input,
  ${META_MIN} AS meta_min,
  CASE WHEN jsonb_typeof(pu.raw_response_meta) = 'object' AND (pu.raw_response_meta->>'status') ~ '^[0-9]{3}$'
       THEN (pu.raw_response_meta->>'status')::int END AS unpaid_status,
  CASE WHEN jsonb_typeof(pu.raw_response_meta) = 'object' THEN pu.raw_response_meta->>'selection' END AS selection,
  pu.settlement_verify_reason,
  to_char(pu.settlement_verified_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS settlement_verified_at,
  ${LISTING_MAX_TIMEOUT} AS listing_max_timeout,
  ${DECLARES_HEADERS} AS declares_headers,
  ${PATH_TEMPLATE} AS path_template,
  ${CHALLENGE_MIN} AS challenge_min,
  CASE WHEN jsonb_typeof(pu.raw_response_meta) = 'object' THEN left(pu.raw_response_meta->>'declaredAmount', 30) END AS declared_amount,
  CASE WHEN jsonb_typeof(pu.raw_response_meta) = 'object' THEN left(pu.raw_response_meta->>'declaredPayTo', 100) END AS declared_pay_to,
  (pu.auth_nonce IS NOT NULL AND pu.auth_nonce <> '') AS has_auth_nonce,
  CASE WHEN jsonb_typeof(pu.raw_response_meta) = 'object' AND pu.raw_response_meta->>'phase' = 'paid'
       THEN left(pu.raw_response_meta->>'contentType', 60) END AS paid_content_type,
  coalesce(jsonb_typeof(pu.raw_settlement) = 'object', false) AS receipt_present,
  CASE WHEN jsonb_typeof(pu.raw_settlement->'success') = 'boolean' THEN (pu.raw_settlement->>'success')::boolean END AS receipt_success,
  CASE WHEN jsonb_typeof(pu.raw_settlement) = 'object' THEN left(pu.raw_settlement->>'errorReason', 60) END AS receipt_error_reason,
  ${EXAMPLE_INPUT} AS example_input
`;

/**
 * 出品ごとに 1 行を選ぶ問い合わせ（DISTINCT ON）の外側で example_input を足す。DISTINCT ON の中で当てると全部の行に
 * jsonpath が走る（本番 2026-09-29 の EXPLAIN ANALYZE: 38 ms → 745 ms）。外側なら選んだ行（出品の数）だけ。
 */
function withExampleInput(inner: ReturnType<typeof sql>) {
  return sql`SELECT x.*, (SELECT ${EXAMPLE_INPUT} FROM x402_endpoints e WHERE e.id = x.endpoint_id::uuid) AS example_input FROM (${inner}) x`;
}

/**
 * 売り手の依頼で開いた記録の source。値は seller-retest-requests.ts の SELLER_RETEST_REQUEST_SOURCE と同じ
 * （tests/sellers-fix-modes.test.ts が一致を固定する。あのモジュールは払う側を import するので、公開頁のここからは読まない）。
 * この記録の購入は /sellers・export・判定に普通どおり出すので BASE_LISTING からは外さず、件数の見出しだけ分けて言う。
 */
export const SELLER_REQUEST_LISTING_SOURCE = "seller_retest_request";

/** Base の出品（active・代表 network が Base）。 */
const BASE_LISTING = sql`e.status = 'active' AND e.network IN (${BASE_A}, ${BASE_B})`;
/** その出品の Base の行と、network の無い行（支払い前に止まった行）。他のチェーンで買った行は入れない。 */
const BASE_ROW = sql`coalesce(pu.network, '') IN (${BASE_A}, ${BASE_B}, '')`;

function toInt(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isInteger(n) ? n : null;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  const x = typeof v === "string" ? safeJson(v) : v;
  return typeof x === "object" && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
}

function safeJson(v: string): unknown {
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

/** 公開・分類用: declared_input は query/body の要約だけ（queryParams は判定用に DB に残す）。 */
function declaredInputSummaryFromDb(v: unknown): Record<string, unknown> | null {
  const raw = asRecord(v);
  if (!raw) return null;
  const out: Record<string, unknown> = {};
  if (typeof raw.query === "string") out.query = raw.query;
  if (typeof raw.body === "string") out.body = raw.body;
  return Object.keys(out).length > 0 ? out : null;
}

export function toRowFacts(r: Record<string, unknown>): SellerRowFacts {
  const authFromCol = str(r.auth_nonce);
  const authNonce = authFromCol ?? (r.has_auth_nonce === true || r.has_auth_nonce === "t" ? "1" : null);
  return {
    id: String(r.id ?? r.row_id ?? ""),
    endpointId: String(r.endpoint_id),
    status: String(r.status),
    httpStatusPaid: toInt(r.http_status_paid),
    txHash: str(r.tx_hash),
  attemptedAt:
    typeof r.attempted_at_utc === "string" && r.attempted_at_utc !== ""
      ? r.attempted_at_utc
      : String(r.attempted_at),
    network: str(r.network),
    method: str(r.method),
    meta: asRecord(r.meta_min),
    schema: asRecord(r.schema_min),
    declaredInput: declaredInputSummaryFromDb(r.declared_input),
    unpaidStatus: toInt(r.unpaid_status),
    // 選んだ枠の名のうち coverage は公開の頁に出さない（選び方の内訳は公開しない）。
    selection: r.selection === "coverage" ? null : str(r.selection),
    verifyReason: str(r.settlement_verify_reason),
    verifiedAt: str(r.settlement_verified_at),
    amountUnits: str(r.amount_units),
    payTo: str(r.pay_to),
    asset: str(r.asset),
    payer: str(r.payer),
    listingMaxTimeoutSeconds: toInt(r.listing_max_timeout),
    declaresHeaders: typeof r.declares_headers === "boolean" ? r.declares_headers : null,
    pathTemplate: typeof r.path_template === "boolean" ? r.path_template : null,
    challenge: challengeOf(r.challenge_min),
    declaredAmount: str(r.declared_amount),
    declaredPayTo: str(r.declared_pay_to),
    authNonce,
    paidContentType: str(r.paid_content_type),
    payloadNonEmpty: typeof r.payload_non_empty === "boolean" ? r.payload_non_empty : null,
    settlementConfirmed: typeof r.settlement_confirmed === "boolean" ? r.settlement_confirmed : null,
    receiptPresent: typeof r.receipt_present === "boolean" ? r.receipt_present : null,
    receiptSuccess: typeof r.receipt_success === "boolean" ? r.receipt_success : null,
    receiptErrorReason: str(r.receipt_error_reason),
    exampleInput: typeof r.example_input === "boolean" ? r.example_input : null,
  };
}

function challengeOf(v: unknown): ChallengeAcceptSummary[] | null {
  const x = typeof v === "string" ? safeJson(v) : v;
  if (!Array.isArray(x)) return null;
  return x
    .filter((a): a is Record<string, unknown> => typeof a === "object" && a !== null && !Array.isArray(a))
    .slice(0, 4)
    .map((a) => ({
      scheme: str(a.scheme),
      network: str(a.network),
      amount: str(a.amount),
      asset: str(a.asset),
      payTo: str(a.payTo),
      maxTimeoutSeconds: toInt(a.maxTimeoutSeconds),
    }));
}

/**
 * retest が次に買い直す売り手（l1-runner の RETEST_SELLERS_SQL をそのまま流す・ホスト → その最新の行の
 * endpoint_id）。旗 OBSERVATORY_L1_CENSUS が on でなければ問い合わせもせず null（＝頁は「eligible for a re-buy」と書かない）。
 * 読めなければ null（書かない側に倒す）。
 */
export async function readRetestQueue(db: Db, enabled: boolean = isCensusEnabled()): Promise<RetestQueue | null> {
  if (!enabled) return null;
  try {
    const rows = rowsOf(await db.execute(RETEST_SELLERS_SQL));
    return new Map(rows.map((r) => [String(r.host), { endpointId: String(r.endpoint_id), reason: String(r.reason) }]));
  } catch {
    return null;
  }
}

export async function readSellerBoard(db: Db, retestEnabled: boolean = isCensusEnabled()): Promise<SellerBoard> {
  const fetchedAt = new Date().toISOString();
  const hostsRaw = await db.execute(sql`
    SELECT ${HOST_SQL} AS host, count(*)::int AS listings,
           count(*) FILTER (WHERE e.source = ${SELLER_REQUEST_LISTING_SOURCE})::int AS seller_request_listings
    FROM x402_endpoints e
    WHERE ${BASE_LISTING}
    GROUP BY 1`);
  const latestRaw = await db.execute(
    withExampleInput(sql`
    SELECT DISTINCT ON (pu.endpoint_id) ${HOST_SQL} AS host, ${ROW_COLUMNS_BASE}
    FROM x402_l1_purchases pu JOIN x402_endpoints e ON e.id = pu.endpoint_id
    WHERE ${BASE_LISTING} AND ${BASE_ROW}
      AND ${sql.raw(publicPurchaseVisible("pu"))}
    ORDER BY pu.endpoint_id, pu.attempted_at DESC, pu.id DESC`),
  );
  const hosts = rowsOf(hostsRaw).map((r) => ({
    host: String(r.host),
    listings: Number(r.listings),
    sellerRequestListings: Number(r.seller_request_listings),
  }));
  const latest: LatestRow[] = rowsOf(latestRaw).map((r) => ({ ...toRowFacts(r), host: String(r.host) }));
  const days = await readSellerFailureDays(db, latest.filter((r) => sellerCandidateDay(r) !== null).map((r) => r.endpointId));
  return buildSellerBoard(hosts, latest, fetchedAt, await readRetestQueue(db, retestEnabled), days);
}

/**
 * /api/v1/sellers/export.csv（2026-09-29 監査 5 周目）: Base の掲載中の出品すべてと、その最新の購入行（row id 付き）と、
 * readSellerBoard と同じ「候補の失敗の日付」。分類は export.ts（board と同じ関数）が行う。問い合わせは board と同じ形の 3 本。
 */
export async function readSellerExport(db: Db): Promise<{ fetchedAt: string; rows: SellerExportRow[] }> {
  const fetchedAt = new Date().toISOString();
  const listingsRaw = await db.execute(sql`
    SELECT e.id::text AS endpoint_id, e.resource_key, ${HOST_SQL} AS host
    FROM x402_endpoints e
    WHERE ${BASE_LISTING}`);
  const latestRaw = await db.execute(
    withExampleInput(sql`
    SELECT DISTINCT ON (pu.endpoint_id) ${HOST_SQL} AS host, ${ROW_COLUMNS_BASE}, pu.id::text AS row_id
    FROM x402_l1_purchases pu JOIN x402_endpoints e ON e.id = pu.endpoint_id
    WHERE ${BASE_LISTING} AND ${BASE_ROW}
      AND ${sql.raw(publicPurchaseVisible("pu"))}
    ORDER BY pu.endpoint_id, pu.attempted_at DESC, pu.id DESC`),
  );
  const listings: SellerListingRef[] = rowsOf(listingsRaw).map((r) => ({
    endpointId: String(r.endpoint_id),
    resourceKey: String(r.resource_key),
    host: String(r.host),
  }));
  const latest = rowsOf(latestRaw).map((r) => ({ ...toRowFacts(r), host: String(r.host), rowId: String(r.row_id) }));
  const days = await readSellerFailureDays(db, latest.filter((r) => sellerCandidateDay(r) !== null).map((r) => r.endpointId));
  return { fetchedAt, rows: buildSellerExportRows(listings, latest, days, Date.parse(fetchedAt)) };
}

/** 1 ホストだけの sellers/export.csv 行（GET /api/v1/kys の outcomes・同じ分類）。 */
export async function readSellerExportForHost(db: Db, host: string): Promise<SellerExportRow[]> {
  const fetchedAt = new Date().toISOString();
  const listingsRaw = await db.execute(sql`
    SELECT e.id::text AS endpoint_id, e.resource_key, ${HOST_SQL} AS host
    FROM x402_endpoints e
    WHERE ${BASE_LISTING} AND ${HOST_EQ(host)}`);
  const latestRaw = await db.execute(
    withExampleInput(sql`
    SELECT DISTINCT ON (pu.endpoint_id) ${HOST_SQL} AS host, ${ROW_COLUMNS_BASE}, pu.id::text AS row_id
    FROM x402_l1_purchases pu JOIN x402_endpoints e ON e.id = pu.endpoint_id
    WHERE ${BASE_LISTING} AND ${BASE_ROW} AND ${HOST_EQ(host)}
      AND ${sql.raw(publicPurchaseVisible("pu"))}
    ORDER BY pu.endpoint_id, pu.attempted_at DESC, pu.id DESC`),
  );
  const listings: SellerListingRef[] = rowsOf(listingsRaw).map((r) => ({
    endpointId: String(r.endpoint_id),
    resourceKey: String(r.resource_key),
    host: String(r.host),
  }));
  const latest = rowsOf(latestRaw).map((r) => ({ ...toRowFacts(r), host: String(r.host), rowId: String(r.row_id) }));
  const days = await readSellerFailureDays(db, latest.filter((r) => sellerCandidateDay(r) !== null).map((r) => r.endpointId));
  return buildSellerExportRows(listings, latest, days, Date.parse(fetchedAt));
}

/**
 * Base の出品の購入行を全部（読み取りだけ・件数の見積もりと監査の道具用。公開頁からは呼ばない）。
 * 列は頁と同じ ROW_COLUMNS なので、分類は頁と同じになる。
 */
export async function readAllBaseRows(db: Db): Promise<LatestRow[]> {
  const raw = await db.execute(sql`
    SELECT ${HOST_SQL} AS host, ${ROW_COLUMNS}, pu.id::text AS row_id
    FROM x402_l1_purchases pu JOIN x402_endpoints e ON e.id = pu.endpoint_id
    WHERE ${BASE_LISTING} AND ${BASE_ROW}
      AND ${sql.raw(publicPurchaseVisible("pu"))}
    ORDER BY pu.endpoint_id, pu.attempted_at DESC, pu.id DESC`);
  return rowsOf(raw).map((r) => ({ ...toRowFacts(r), host: String(r.host), rowId: String(r.row_id) }) as LatestRow);
}

/**
 * 次に買う目安の材料（next-buy.ts・2026-09-29 第6巡）。l1-runner の候補 SQL と同じ読み方: 窓は status・チェーンを問わない
 * 最新の購入行、成熟は settled の数、冷却は署名後の status（COOLDOWN_STATUSES）の新しい 3 件、L0 は最新のプローブ。
 */
const COOLDOWN_LIST = sql.join(COOLDOWN_STATUSES.map((st) => sql`${st}`), sql`, `);
const NEXT_BUY_COLUMNS = sql`
           (SELECT to_char(max(np.attempted_at) AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
              FROM x402_l1_purchases np WHERE np.endpoint_id = e.id AND ${sql.raw(publicPurchaseVisible("np"))}) AS nb_last_attempt,
           (SELECT count(*)::int FROM x402_l1_purchases ns WHERE ns.endpoint_id = e.id AND ns.status = 'settled' AND ${sql.raw(publicPurchaseVisible("ns"))}) AS nb_settled,
           (SELECT count(*) = ${NON_SETTLING_COOLDOWN_STREAK} AND count(*) FILTER (WHERE rc.status IN ('settled', 'settle_claimed')) = 0
              FROM (SELECT nc.status FROM x402_l1_purchases nc
                    WHERE nc.endpoint_id = e.id AND nc.status IN (${COOLDOWN_LIST}) AND ${sql.raw(publicPurchaseVisible("nc"))}
                    ORDER BY nc.attempted_at DESC, nc.id DESC LIMIT ${NON_SETTLING_COOLDOWN_STREAK}) rc) AS nb_cooldown,
           (SELECT lp.verdict FROM x402_l0_probes lp WHERE lp.endpoint_id = e.id ORDER BY lp.probed_at DESC, lp.id DESC LIMIT 1) AS nb_l0,
           (SELECT to_char(max(lp.probed_at) AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM x402_l0_probes lp WHERE lp.endpoint_id = e.id) AS nb_l0_at,
           (SELECT left(lp.fail_reason, 60) FROM x402_l0_probes lp WHERE lp.endpoint_id = e.id ORDER BY lp.probed_at DESC, lp.id DESC LIMIT 1) AS nb_l0_reason,
           -- 動的な優先（2026-12-09・l1-priority）。公開の読み手なので盲検中の購入行は実績に数えない（publicOnly）。
           (e.id IN (${dynamicPriorityIdsSql({ publicOnly: true })})) AS nb_dynamic_priority`;

function nextBuyFactsOf(r: Record<string, unknown>): NextBuyFacts | null {
  if (typeof r.nb_cooldown !== "boolean") return null;
  return {
    lastAttemptAnyAt: str(r.nb_last_attempt),
    settledCount: toInt(r.nb_settled) ?? 0,
    cooldown: r.nb_cooldown,
    latestL0Verdict: str(r.nb_l0),
    latestL0At: str(r.nb_l0_at),
    latestL0Reason: str(r.nb_l0_reason),
    // 入っている時だけ持たせる（省略は false と同じ・next-buy の NextBuyFacts）。
    ...(r.nb_dynamic_priority === true ? { dynamicPriority: true } : {}),
  };
}

/** その売り手の Base の出品が無ければ null。host は parseSellerHostParam を通した値。 */
export async function readSellerDetail(db: Db, host: string): Promise<SellerDetail | null> {
  const fetchedAt = new Date().toISOString();
  const epRaw = await db.execute(sql`
    SELECT e.id::text AS endpoint_id, e.resource_key, e.resource_url, e.method, e.price_amount,
           CASE WHEN e.resource_id ~ '^[0-9a-f]{64}$' THEN e.resource_id END AS resource_id,
           ${NEXT_BUY_COLUMNS}
    FROM x402_endpoints e
    WHERE ${BASE_LISTING} AND ${HOST_EQ(host)}`);
  const endpoints: SellerEndpointFacts[] = rowsOf(epRaw).map((r) => ({
    endpointId: String(r.endpoint_id),
    resourceKey: String(r.resource_key),
    resourceUrl: String(r.resource_url),
    method: str(r.method),
    priceAmount: str(r.price_amount),
    resourceId: str(r.resource_id),
    nextBuyFacts: nextBuyFactsOf(r),
  }));
  if (endpoints.length === 0) return null;
  const ids = JSON.stringify(endpoints.map((e) => e.endpointId));
  const rowsRaw = await db.execute(
    withExampleInput(sql`
    SELECT * FROM (
      SELECT ${ROW_COLUMNS_BASE},
             row_number() OVER (PARTITION BY pu.endpoint_id ORDER BY pu.attempted_at DESC, pu.id DESC) AS rn
      FROM x402_l1_purchases pu JOIN x402_endpoints e ON e.id = pu.endpoint_id
      WHERE pu.endpoint_id IN (SELECT (jsonb_array_elements_text(${ids}::jsonb))::uuid) AND ${BASE_ROW}
        AND ${sql.raw(publicPurchaseVisible("pu"))}
    ) t
    WHERE t.rn <= ${1 + EARLIER_ROWS_SHOWN}`),
  );
  const rows = rowsOf(rowsRaw).map(toRowFacts);
  const days = await readSellerFailureDays(db, rows.filter((r) => sellerCandidateDay(r) !== null).map((r) => r.endpointId));
  const otherRaw = await db.execute(sql`
    SELECT DISTINCT ON (pu.endpoint_id)
      pu.endpoint_id::text AS endpoint_id,
      pu.network,
      pu.status,
      to_char(pu.attempted_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS attempted_at,
      pu.http_status_paid,
      pu.tx_hash,
      pu.payload_non_empty,
      (${sql.raw(asyncResultDeliveredPredicate("pu"))}) AS async_result_delivered
    FROM x402_l1_purchases pu
    WHERE pu.endpoint_id IN (SELECT (jsonb_array_elements_text(${ids}::jsonb))::uuid)
      AND coalesce(pu.network, '') NOT IN (${BASE_A}, ${BASE_B}, '')
      AND pu.status IN (${sql.join([...SIGNED_ROW_STATUSES].map((s) => sql`${s}`), sql`, `)})
      AND ${sql.raw(publicPurchaseVisible("pu"))}
    ORDER BY pu.endpoint_id, pu.attempted_at DESC, pu.id DESC`);
  const otherAttempts: OtherChainAttempt[] = [];
  for (const r of rowsOf(otherRaw)) {
    const network = str(r.network);
    const status = str(r.status);
    const attemptedAt = str(r.attempted_at);
    if (!network || !status || !attemptedAt) continue;
    otherAttempts.push({
      endpointId: String(r.endpoint_id),
      network,
      status,
      attemptedAt,
      httpStatusPaid: toInt(r.http_status_paid),
      txHash: str(r.tx_hash),
      payloadNonEmpty: typeof r.payload_non_empty === "boolean" ? r.payload_non_empty : null,
      asyncResultDelivered: r.async_result_delivered === true,
    });
  }
  return buildSellerDetail(
    host,
    endpoints,
    rows,
    fetchedAt,
    days,
    otherAttempts,
    await readWithdrawnRoutes(db, host),
  );
}

/**
 * One page of listings for /sellers/[host] pagination when the Data Cache holds fewer
 * than all listings. The order is computed in JS with the same keys and comparison as
 * buildSellerDetail (compareListings: second-precision UTC strings, localeCompare on
 * resource_key), so the cached prefix and the DB pages never overlap or skip a listing.
 * 5 queries: the sort keys of every listing of the host, then the details of the page's listings only.
 */
export async function readSellerDetailListingsSlice(
  db: Db,
  host: string,
  offset: number,
  limit: number,
  fetchedAt: string,
): Promise<SellerListing[]> {
  if (limit <= 0 || offset < 0) return [];
  const keysRaw = await db.execute(sql`
    WITH eps AS (
      SELECT e.id, e.resource_key FROM x402_endpoints e
      WHERE ${BASE_LISTING} AND ${HOST_EQ(host)}
    ),
    b AS (
      SELECT pu.endpoint_id, max(pu.attempted_at) AS m
      FROM x402_l1_purchases pu JOIN eps ON eps.id = pu.endpoint_id
      WHERE ${BASE_ROW}
        AND ${sql.raw(publicPurchaseVisible("pu"))}
      GROUP BY pu.endpoint_id
    ),
    o AS (
      SELECT pu.endpoint_id, max(pu.attempted_at) AS m
      FROM x402_l1_purchases pu JOIN eps ON eps.id = pu.endpoint_id
      WHERE coalesce(pu.network, '') NOT IN (${BASE_A}, ${BASE_B}, '')
        AND pu.status IN (${sql.join([...SIGNED_ROW_STATUSES].map((s) => sql`${s}`), sql`, `)})
      AND ${sql.raw(publicPurchaseVisible("pu"))}
      GROUP BY pu.endpoint_id
    )
    SELECT eps.id::text AS endpoint_id, eps.resource_key,
           to_char(b.m AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS base_at,
           to_char(o.m AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS other_at
    FROM eps LEFT JOIN b ON b.endpoint_id = eps.id LEFT JOIN o ON o.endpoint_id = eps.id`);
  const keys = rowsOf(keysRaw).map((r) => {
    const base = str(r.base_at);
    const other = str(r.other_at);
    const at = base && other ? (base > other ? base : other) : (base ?? other);
    return { endpointId: String(r.endpoint_id), resourceKey: String(r.resource_key), at };
  });
  keys.sort((x, y) => {
    if (x.at && y.at)
      return y.at.localeCompare(x.at) || x.resourceKey.localeCompare(y.resourceKey) || x.endpointId.localeCompare(y.endpointId);
    if (x.at) return -1;
    if (y.at) return 1;
    return x.resourceKey.localeCompare(y.resourceKey) || x.endpointId.localeCompare(y.endpointId);
  });
  const pageIds = keys.slice(offset, offset + limit).map((k) => k.endpointId);
  if (pageIds.length === 0) return [];
  const epRaw = await db.execute(sql`
    SELECT e.id::text AS endpoint_id, e.resource_key, e.resource_url, e.method, e.price_amount,
           CASE WHEN e.resource_id ~ '^[0-9a-f]{64}$' THEN e.resource_id END AS resource_id,
           ${NEXT_BUY_COLUMNS}
    FROM x402_endpoints e
    WHERE e.id IN (SELECT (jsonb_array_elements_text(${JSON.stringify(pageIds)}::jsonb))::uuid)`);
  const endpoints: SellerEndpointFacts[] = rowsOf(epRaw).map((r) => ({
    endpointId: String(r.endpoint_id),
    resourceKey: String(r.resource_key),
    resourceUrl: String(r.resource_url),
    method: str(r.method),
    priceAmount: str(r.price_amount),
    resourceId: str(r.resource_id),
    nextBuyFacts: nextBuyFactsOf(r),
  }));
  if (endpoints.length === 0) return [];
  const ids = JSON.stringify(endpoints.map((e) => e.endpointId));
  const rowsRaw = await db.execute(
    withExampleInput(sql`
    SELECT * FROM (
      SELECT ${ROW_COLUMNS_BASE},
             row_number() OVER (PARTITION BY pu.endpoint_id ORDER BY pu.attempted_at DESC, pu.id DESC) AS rn
      FROM x402_l1_purchases pu JOIN x402_endpoints e ON e.id = pu.endpoint_id
      WHERE pu.endpoint_id IN (SELECT (jsonb_array_elements_text(${ids}::jsonb))::uuid) AND ${BASE_ROW}
        AND ${sql.raw(publicPurchaseVisible("pu"))}
    ) t
    WHERE t.rn <= ${1 + EARLIER_ROWS_SHOWN}`),
  );
  const rows = rowsOf(rowsRaw).map(toRowFacts);
  const days = await readSellerFailureDays(db, rows.filter((r) => sellerCandidateDay(r) !== null).map((r) => r.endpointId));
  const otherRaw = await db.execute(sql`
    SELECT DISTINCT ON (pu.endpoint_id)
      pu.endpoint_id::text AS endpoint_id,
      pu.network,
      pu.status,
      to_char(pu.attempted_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS attempted_at,
      pu.http_status_paid,
      pu.tx_hash,
      pu.payload_non_empty,
      (${sql.raw(asyncResultDeliveredPredicate("pu"))}) AS async_result_delivered
    FROM x402_l1_purchases pu
    WHERE pu.endpoint_id IN (SELECT (jsonb_array_elements_text(${ids}::jsonb))::uuid)
      AND coalesce(pu.network, '') NOT IN (${BASE_A}, ${BASE_B}, '')
      AND pu.status IN (${sql.join([...SIGNED_ROW_STATUSES].map((s) => sql`${s}`), sql`, `)})
      AND ${sql.raw(publicPurchaseVisible("pu"))}
    ORDER BY pu.endpoint_id, pu.attempted_at DESC, pu.id DESC`);
  const otherAttempts: OtherChainAttempt[] = [];
  for (const r of rowsOf(otherRaw)) {
    const network = str(r.network);
    const status = str(r.status);
    const attemptedAt = str(r.attempted_at);
    if (!network || !status || !attemptedAt) continue;
    otherAttempts.push({
      endpointId: String(r.endpoint_id),
      network,
      status,
      attemptedAt,
      httpStatusPaid: toInt(r.http_status_paid),
      txHash: str(r.tx_hash),
      payloadNonEmpty: typeof r.payload_non_empty === "boolean" ? r.payload_non_empty : null,
      asyncResultDelivered: r.async_result_delivered === true,
    });
  }
  return buildSellerDetail(host, endpoints, rows, fetchedAt, days, otherAttempts).listings;
}

function withdrawnRoutesOf(raw: Record<string, unknown>[]): NonNullable<SellerDetail["withdrawnRoutes"]> {
  const out: NonNullable<SellerDetail["withdrawnRoutes"]> = [];
  for (const r of raw) {
    const word = publicProbeWord(String(r.status), parseProbeVerdicts(r.verdicts as string[] | string | null));
    const open = r.l1_open === true || r.l1_open === "t" || r.l1_open === "true";
    if (word !== "withdrawn" && !open) continue;
    out.push({ endpointId: String(r.endpoint_id), resourceKey: String(r.resource_key) });
  }
  out.sort((a, b) => a.resourceKey.localeCompare(b.resourceKey) || a.endpointId.localeCompare(b.endpointId));
  return out;
}

const WITHDRAWN_ROUTES_SELECT = sql`
  SELECT ${HOST_SQL} AS host, e.id::text AS endpoint_id, e.resource_key, e.status,
         lp.verdicts,
         EXISTS (
           SELECT 1 FROM x402_l1_purchases pu
           WHERE pu.endpoint_id = e.id
             AND ${sql.raw(publicPurchaseVisible("pu"))}
             AND pu.status IN (${sql.join(
               NONSETTLED_PAID_ATTEMPT_STATUSES.map((s) => sql`${s}`),
               sql`, `,
             )})
         ) AS l1_open
  FROM x402_endpoints e
  LEFT JOIN LATERAL (
    SELECT array_agg(v.verdict ORDER BY v.probed_at DESC, v.id DESC) AS verdicts
    FROM (
      SELECT verdict, probed_at, id FROM x402_l0_probes p
      WHERE p.endpoint_id = e.id
      ORDER BY probed_at DESC, id DESC
      LIMIT ${MIN_CONSECUTIVE_FAILS_TO_PUBLISH}
    ) v
  ) lp ON true
  WHERE e.status = 'delisted'`;

/**
 * Up to REPUTATION_DETAIL_READ_LIMIT hosts in a fixed number of DB round-trips (not one call per host).
 * Hosts with no Base listing map to null, matching repeated readSellerDetail.
 */
export async function readSellerDetailsBatch(
  db: Db,
  hosts: readonly string[],
): Promise<Map<string, SellerDetail | null>> {
  const out = new Map<string, SellerDetail | null>();
  const unique = [...new Set(hosts)];
  for (const h of unique) out.set(h, null);
  if (unique.length === 0) return out;

  const fetchedAt = new Date().toISOString();
  const hostsJson = JSON.stringify(unique);

  const epRaw = await db.execute(sql`
    SELECT ${HOST_SQL} AS host, e.id::text AS endpoint_id, e.resource_key, e.resource_url, e.method, e.price_amount,
           CASE WHEN e.resource_id ~ '^[0-9a-f]{64}$' THEN e.resource_id END AS resource_id,
           ${NEXT_BUY_COLUMNS}
    FROM x402_endpoints e
    WHERE ${BASE_LISTING} AND ${HOST_SQL} IN (SELECT jsonb_array_elements_text(${hostsJson}::jsonb))`);

  const endpointsByHost = new Map<string, SellerEndpointFacts[]>();
  const allEndpointIds: string[] = [];
  for (const r of rowsOf(epRaw)) {
    const host = String(r.host);
    const ep: SellerEndpointFacts = {
      endpointId: String(r.endpoint_id),
      resourceKey: String(r.resource_key),
      resourceUrl: String(r.resource_url),
      method: str(r.method),
      priceAmount: str(r.price_amount),
      resourceId: str(r.resource_id),
      nextBuyFacts: nextBuyFactsOf(r),
    };
    const list = endpointsByHost.get(host) ?? [];
    list.push(ep);
    endpointsByHost.set(host, list);
    allEndpointIds.push(ep.endpointId);
  }
  if (allEndpointIds.length === 0) return out;

  const ids = JSON.stringify(allEndpointIds);
  const rowsRaw = await db.execute(
    withExampleInput(sql`
    SELECT * FROM (
      SELECT ${ROW_COLUMNS_BASE},
             row_number() OVER (PARTITION BY pu.endpoint_id ORDER BY pu.attempted_at DESC, pu.id DESC) AS rn
      FROM x402_l1_purchases pu JOIN x402_endpoints e ON e.id = pu.endpoint_id
      WHERE pu.endpoint_id IN (SELECT (jsonb_array_elements_text(${ids}::jsonb))::uuid) AND ${BASE_ROW}
        AND ${sql.raw(publicPurchaseVisible("pu"))}
    ) t
    WHERE t.rn <= ${1 + EARLIER_ROWS_SHOWN}`),
  );
  const rows = rowsOf(rowsRaw).map(toRowFacts);
  const rowsByHost = new Map<string, SellerRowFacts[]>();
  const endpointHost = new Map<string, string>();
  for (const [host, eps] of endpointsByHost) {
    for (const e of eps) endpointHost.set(e.endpointId, host);
  }
  for (const r of rows) {
    const host = endpointHost.get(r.endpointId);
    if (!host) continue;
    const list = rowsByHost.get(host) ?? [];
    list.push(r);
    rowsByHost.set(host, list);
  }

  const days = await readSellerFailureDays(
    db,
    rows.filter((r) => sellerCandidateDay(r) !== null).map((r) => r.endpointId),
  );

  const otherRaw = await db.execute(sql`
    SELECT DISTINCT ON (pu.endpoint_id)
      pu.endpoint_id::text AS endpoint_id,
      pu.network,
      pu.status,
      to_char(pu.attempted_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS attempted_at,
      pu.http_status_paid,
      pu.tx_hash,
      pu.payload_non_empty,
      (${sql.raw(asyncResultDeliveredPredicate("pu"))}) AS async_result_delivered
    FROM x402_l1_purchases pu
    WHERE pu.endpoint_id IN (SELECT (jsonb_array_elements_text(${ids}::jsonb))::uuid)
      AND coalesce(pu.network, '') NOT IN (${BASE_A}, ${BASE_B}, '')
      AND pu.status IN (${sql.join([...SIGNED_ROW_STATUSES].map((s) => sql`${s}`), sql`, `)})
      AND ${sql.raw(publicPurchaseVisible("pu"))}
    ORDER BY pu.endpoint_id, pu.attempted_at DESC, pu.id DESC`);
  const otherByHost = new Map<string, OtherChainAttempt[]>();
  for (const r of rowsOf(otherRaw)) {
    const network = str(r.network);
    const status = str(r.status);
    const attemptedAt = str(r.attempted_at);
    if (!network || !status || !attemptedAt) continue;
    const endpointId = String(r.endpoint_id);
    const host = endpointHost.get(endpointId);
    if (!host) continue;
    const list = otherByHost.get(host) ?? [];
    list.push({
      endpointId,
      network,
      status,
      attemptedAt,
      httpStatusPaid: toInt(r.http_status_paid),
      txHash: str(r.tx_hash),
      payloadNonEmpty: typeof r.payload_non_empty === "boolean" ? r.payload_non_empty : null,
      asyncResultDelivered: r.async_result_delivered === true,
    });
    otherByHost.set(host, list);
  }

  const withdrawnRaw = await db.execute(sql`
    ${WITHDRAWN_ROUTES_SELECT} AND ${HOST_SQL} IN (SELECT jsonb_array_elements_text(${hostsJson}::jsonb))`);
  const withdrawnByHost = new Map<string, NonNullable<SellerDetail["withdrawnRoutes"]>>();
  const groupedWithdrawn = new Map<string, Record<string, unknown>[]>();
  for (const r of rowsOf(withdrawnRaw)) {
    const host = String(r.host);
    const list = groupedWithdrawn.get(host) ?? [];
    list.push(r);
    groupedWithdrawn.set(host, list);
  }
  for (const [host, rs] of groupedWithdrawn) withdrawnByHost.set(host, withdrawnRoutesOf(rs));

  for (const host of unique) {
    const endpoints = endpointsByHost.get(host);
    if (!endpoints?.length) continue;
    out.set(
      host,
      buildSellerDetail(
        host,
        endpoints,
        rowsByHost.get(host) ?? [],
        fetchedAt,
        days,
        otherByHost.get(host) ?? [],
        withdrawnByHost.get(host) ?? [],
      ),
    );
  }
  return out;
}

/** Delisted routes of this host whose public L0 word is withdrawn, or that have a non-settled paid attempt. */
async function readWithdrawnRoutes(db: Db, host: string): Promise<NonNullable<SellerDetail["withdrawnRoutes"]>> {
  const raw = await db.execute(sql`${WITHDRAWN_ROUTES_SELECT} AND ${HOST_EQ(host)}`);
  return withdrawnRoutesOf(rowsOf(raw));
}

const SIGNED_LIST = [...SIGNED_ROW_STATUSES];

/**
 * 出品ごとの、seller の側の候補になった失敗の UTC の日付（2026-09-29 第4巡・2 回確定の材料）。
 * 候補が 1 つも無い出品は問い合わせない（呼び手が候補のある出品だけを渡す）。Base の出品の Base の行だけを見る
 * （頁の数え方と同じ）。署名していない行は候補にならないので読まない。
 */
export async function readSellerFailureDays(db: Db, endpointIds: readonly string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  const unique = [...new Set(endpointIds)];
  if (unique.length === 0) return out;
  const ids = JSON.stringify(unique);
  const raw = await db.execute(sql`
    SELECT ${ROW_COLUMNS}
    FROM x402_l1_purchases pu JOIN x402_endpoints e ON e.id = pu.endpoint_id
    WHERE pu.endpoint_id IN (SELECT (jsonb_array_elements_text(${ids}::jsonb))::uuid) AND ${BASE_ROW}
      AND ${sql.raw(publicPurchaseVisible("pu"))}
      AND pu.status IN (${sql.join(SIGNED_LIST.map((st) => sql`${st}`), sql`, `)})`);
  for (const r of rowsOf(raw).map(toRowFacts)) {
    const day = sellerCandidateDay(r);
    if (day === null) continue;
    const set = out.get(r.endpointId) ?? new Set<string>();
    set.add(day);
    out.set(r.endpointId, set);
  }
  return out;
}

/**
 * 記録頁（/observatory/e/[id]）とそのバッジ用: 1 出品の購入行を全部（チェーンを問わない）読み、売り手頁と同じ語で
 * 分類する（board.ts の buildRecordSides）。行が無ければ空。
 */
export async function readRecordSides(db: Db, endpointId: string): Promise<RecordSides> {
  return readRecordSidesForEndpoints(db, [endpointId]);
}

/**
 * 2026-12-16: readRecordSides を出品の集合で読む。判定（seller-facts loadSellerFacts）が、同じ resource_id で
 * pay_to・network が同じ兄弟行の購入まで読むときに使う。行ごとの分類は readRecordSides と同じ（各行は自分の出品に JOIN）。
 */
export async function readRecordSidesForEndpoints(db: Db, endpointIds: readonly string[]): Promise<RecordSides> {
  const ids = [...new Set(endpointIds)];
  if (ids.length === 0) return buildRecordSides([]);
  const raw = await db.execute(sql`
    SELECT ${ROW_COLUMNS}, pu.id::text AS row_id
    FROM x402_l1_purchases pu JOIN x402_endpoints e ON e.id = pu.endpoint_id
    WHERE pu.endpoint_id IN (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})
      AND ${sql.raw(publicPurchaseVisible("pu"))}
    ORDER BY pu.attempted_at DESC, pu.id DESC`);
  return buildRecordSides(rowsOf(raw).map(toRowFacts));
}

/**
 * 届かなかった購入行（delivered 以外）を 1 つでも持つ出品の id（2026-09-29 第5巡）。sitemap-observatory.xml は
 * これを外す（記録頁の noindex と同じ条件・board.ts の RecordSides.undelivered）。delivered は delivery.ts の isDelivered（2026-09-29 監査 7 周目から 202・空の本文を除く）
 * （settled かつ HTTP が 2xx）と同じ述語。2026-12-08.1 から、settled で 202・HTTP なし（settledResultUnseenPredicate・結果を見届けていない）
 * の行だけでは外さない（board.ts の RecordSides.resultUnseen）。本番 2026-09-29: 約 4,100 件・7 ms。
 */
export async function readEndpointsWithUndeliveredL1(db: Db): Promise<Set<string>> {
  const raw = await db.execute(sql`
    SELECT DISTINCT pu.endpoint_id::text AS endpoint_id
    FROM x402_l1_purchases pu
    WHERE NOT ${sql.raw(deliveredPredicate("pu"))}
      AND NOT ${sql.raw(settledResultUnseenPredicate("pu"))}
      AND ${sql.raw(publicPurchaseVisible("pu"))}`);
  return new Set(rowsOf(raw).map((r) => String(r.endpoint_id)));
}

/**
 * 届いた L1 の購入行（deliveredPredicate）が 1 つでもある出品の集合（2026-11-12 SEO）。
 * sitemap-observatory.xml は、これに入り、しかも届かなかった行の無い出品だけを載せる
 * （L0 のプローブだけの薄い頁でクロールを使わず、購入の証拠がある頁へ回す）。
 */
export async function readEndpointsWithDeliveredL1(db: Db, withinDays?: number): Promise<Set<string>> {
  // 2026-12-08 監査 r2 C: withinDays を渡すと、届いた行がその日数以内にある出品だけ（記録頁の index と同じ 30 日）。
  const window =
    withinDays === undefined ? sql`` : sql`AND pu.attempted_at >= now() - make_interval(days => ${withinDays}::int)`;
  const raw = await db.execute(sql`
    SELECT DISTINCT pu.endpoint_id::text AS endpoint_id
    FROM x402_l1_purchases pu
    WHERE ${sql.raw(deliveredPredicate("pu"))}
      AND ${sql.raw(publicPurchaseVisible("pu"))}
      ${window}`);
  return new Set(rowsOf(raw).map((r) => String(r.endpoint_id)));
}

/**
 * 2026-12-30: 公開の届いた購入が minDeliveries 回以上ある出品の集合（期間は問わない）。sitemap-observatory.xml が薄い記録の頁を
 * 外すのに使う。数えるのは公開の行だけ（publicPurchaseVisible）。伏せた購入は、数にも、外した理由にも出ない。
 */
export async function readEndpointsWithRepeatDeliveredL1(db: Db, minDeliveries: number): Promise<Set<string>> {
  const raw = await db.execute(sql`
    SELECT pu.endpoint_id::text AS endpoint_id
    FROM x402_l1_purchases pu
    WHERE ${sql.raw(deliveredPredicate("pu"))}
      AND ${sql.raw(publicPurchaseVisible("pu"))}
    GROUP BY pu.endpoint_id
    HAVING count(*) >= ${minDeliveries}::int`);
  return new Set(rowsOf(raw).map((r) => String(r.endpoint_id)));
}

/**
 * その host が売り手の一覧に居るか（sellerHostIsListed と同じ集合）。
 * Base の active 出品か、公開の購入行が 1 件でもあるか。sellerHostResourceKeyWhere でその host だけに絞る。
 * 読めなければ投げる。呼び手は挿入しない。
 */
export async function readSellerHostListed(db: Db, host: string): Promise<boolean> {
  const raw = await db.execute(sql`
    SELECT 1 AS listed
    FROM x402_endpoints e
    WHERE ${sellerHostResourceKeyWhere(sql`e.resource_key`, host)}
      AND (
        ${BASE_LISTING}
        OR EXISTS (
          SELECT 1 FROM x402_l1_purchases pu
          WHERE pu.endpoint_id = e.id
            AND ${sql.raw(publicPurchaseVisible("pu"))}
        )
      )
    LIMIT 1`);
  return rowsOf(raw).length > 0;
}

/**
 * 購入行が 1 つでもある host の集合（チェーン・出品の状態を問わない）。頁はこれをキャッシュして持ち、
 * ここに無い host は host ごとの問い合わせを走らせずに 404 にする（でたらめな host に DB を読ませない）。
 */
export async function readPurchasedHosts(db: Db): Promise<string[]> {
  const raw = await db.execute(sql`
    SELECT DISTINCT ${HOST_SQL} AS host
    FROM x402_endpoints e
    WHERE EXISTS (SELECT 1 FROM x402_l1_purchases pu WHERE pu.endpoint_id = e.id AND ${sql.raw(publicPurchaseVisible("pu"))})`);
  return rowsOf(raw)
    .map((r) => String(r.host))
    .sort();
}

/**
 * Base の出品が無い売り手の簡易頁（2026-09-29）。その host の出品ごとに最新の購入行を 1 行（チェーンを問わない）。
 * 購入行が無ければ null。host は parseSellerHostParam を通した値。
 */
export async function readSellerOtherChains(db: Db, host: string): Promise<SellerOtherChains | null> {
  const fetchedAt = new Date().toISOString();
  const raw = await db.execute(
    withExampleInput(sql`
    SELECT DISTINCT ON (pu.endpoint_id) ${ROW_COLUMNS_BASE}, e.resource_key, e.network AS catalog_network, e.status AS catalog_status
    FROM x402_l1_purchases pu JOIN x402_endpoints e ON e.id = pu.endpoint_id
    WHERE ${HOST_EQ(host)}
      AND ${sql.raw(publicPurchaseVisible("pu"))}
    ORDER BY pu.endpoint_id, pu.attempted_at DESC, pu.id DESC`),
  );
  const rows = rowsOf(raw).map((r) => ({
    resourceKey: String(r.resource_key),
    catalogNetwork: str(r.catalog_network),
    catalogStatus: str(r.catalog_status),
    facts: toRowFacts(r),
  }));
  return buildSellerOtherChains(host, rows, fetchedAt);
}

/** Host badge と export.csv?days=30 の settled 件数を同じ窓・同じホスト規則で数える。 */
export const HOST_BADGE_WINDOW_DAYS = 30;

export type HostBadgeStats = { settled: number; answered: number };

export async function readHostBadgeStats(db: Db, host: string): Promise<HostBadgeStats> {
  const raw = await db.execute(sql`
    SELECT count(*) FILTER (WHERE pu.status = 'settled')::int AS settled,
           count(*) FILTER (WHERE ${sql.raw(answeredHttpPredicate("pu"))})::int AS answered
    FROM x402_l1_purchases pu
    JOIN x402_endpoints e ON e.id = pu.endpoint_id
    WHERE ${HOST_EQ(host)}
      AND pu.attempted_at >= now() - make_interval(days => ${HOST_BADGE_WINDOW_DAYS}::int)
      AND ${sql.raw(publicPurchaseVisible("pu"))}`);
  const row = rowsOf(raw)[0];
  return {
    settled: Number(row?.settled ?? 0),
    answered: Number(row?.answered ?? 0),
  };
}

/** Hosts with at least one delivered purchase in the rolling window (I4 · host badge window). */
export async function readHostsWithDeliveredInWindow(db: Db, days: number): Promise<Set<string>> {
  const raw = await db.execute(sql`
    SELECT DISTINCT ${HOST_SQL} AS host
    FROM x402_l1_purchases pu
    JOIN x402_endpoints e ON e.id = pu.endpoint_id
    WHERE ${sql.raw(deliveredPredicate("pu"))}
      AND pu.attempted_at >= now() - make_interval(days => ${days}::int)
      AND ${sql.raw(publicPurchaseVisible("pu"))}`);
  return new Set(rowsOf(raw).map((r) => String(r.host)));
}

/**
 * 2026-12-08 SEO P1-5: hosts with at least one vet402 purchase whose payment settled on-chain (status 'settled',
 * any chain, publicly visible). A host outside this set has zero settled vet402 purchases, so its seller page
 * stays noindex and out of the sitemap even when the payee wallet is claimed.
 */
export async function readHostsWithSettledPurchase(db: Db): Promise<Set<string>> {
  const raw = await db.execute(sql`
    SELECT DISTINCT ${HOST_SQL} AS host
    FROM x402_l1_purchases pu
    JOIN x402_endpoints e ON e.id = pu.endpoint_id
    WHERE pu.status = 'settled'
      AND ${sql.raw(publicPurchaseVisible("pu"))}`);
  return new Set(rowsOf(raw).map((r) => String(r.host)));
}

/** Hosts with at least one delivered purchase on a chain (networkFilterIds spellings). Used with the I4 gate on chain guide pages. */
export async function readHostsWithDeliveredOnNetwork(db: Db, networkFilter: string): Promise<Set<string>> {
  const ids = networkFilterIds(networkFilter);
  if (ids.length === 0) return new Set();
  const networkList = sql.join(ids.map((id) => sql`${id}`), sql`, `);
  const raw = await db.execute(sql`
    SELECT DISTINCT ${HOST_SQL} AS host
    FROM x402_l1_purchases pu
    JOIN x402_endpoints e ON e.id = pu.endpoint_id
    WHERE ${sql.raw(deliveredPredicate("pu"))}
      AND pu.network IN (${networkList})
      AND ${sql.raw(publicPurchaseVisible("pu"))}`);
  return new Set(rowsOf(raw).map((r) => String(r.host)));
}

/** Hosts with a delivered purchase on a chain inside the rolling day window. */
export async function readHostsWithDeliveredOnNetworkInWindow(
  db: Db,
  networkFilter: string,
  days: number,
): Promise<Set<string>> {
  const ids = networkFilterIds(networkFilter);
  if (ids.length === 0) return new Set();
  const networkList = sql.join(ids.map((id) => sql`${id}`), sql`, `);
  const raw = await db.execute(sql`
    SELECT DISTINCT ${HOST_SQL} AS host
    FROM x402_l1_purchases pu
    JOIN x402_endpoints e ON e.id = pu.endpoint_id
    WHERE ${sql.raw(deliveredPredicate("pu"))}
      AND pu.network IN (${networkList})
      AND pu.attempted_at >= now() - make_interval(days => ${days}::int)
      AND ${sql.raw(publicPurchaseVisible("pu"))}`);
  return new Set(rowsOf(raw).map((r) => String(r.host)));
}

export type ChainDeliveredStatsRow = {
  host: string;
  lastDeliveredAt: string;
  deliveredCount: number;
};

/** Per-host delivered counts on one chain inside the rolling window (for /x402/chains/{slug}/sellers). */
export async function readChainDeliveredStatsOnNetwork(
  db: Db,
  networkFilter: string,
  days: number,
): Promise<ChainDeliveredStatsRow[]> {
  const ids = networkFilterIds(networkFilter);
  if (ids.length === 0) return [];
  const networkList = sql.join(ids.map((id) => sql`${id}`), sql`, `);
  const raw = await db.execute(sql`
    SELECT ${HOST_SQL} AS host,
           max(pu.attempted_at) FILTER (WHERE ${sql.raw(publicPurchaseVisible("pu"))}) AS last_delivered_at,
           count(*)::int AS delivered_count
    FROM x402_l1_purchases pu
    JOIN x402_endpoints e ON e.id = pu.endpoint_id
    WHERE ${sql.raw(deliveredPredicate("pu"))}
      AND pu.network IN (${networkList})
      AND pu.attempted_at >= now() - make_interval(days => ${days}::int)
      AND ${sql.raw(publicPurchaseVisible("pu"))}
    GROUP BY 1
    ORDER BY max(pu.attempted_at) DESC, ${HOST_SQL} ASC`);
  return rowsOf(raw).map((r) => ({
    host: String(r.host),
    lastDeliveredAt: new Date(String(r.last_delivered_at)).toISOString(),
    deliveredCount: Number(r.delivered_count ?? 0),
  }));
}

/** Host name taken from verified_payees.url with the same rule as sellerHostOf (SQL side). */
const PAYEE_CLAIM_URL_HOST = `lower(regexp_replace(
  split_part(regexp_replace(regexp_replace(vp.url, '^https?://', ''), '^//', ''), '/', 1),
  ':[0-9]+$',
  ''))`;

/**
 * Hosts indexable via payee claim (verified_payees). Wallet-only claims do not
 * pull in every host that shares the pay_to (C1): the claim must bind this host
 * (url hostname matches), or the host has no signed outcome yet, or its latest
 * signed outcome (COOLDOWN_STATUSES) on Base was delivered, is held as
 * inconclusive, or settled with a result vet402 did not see (202 Accepted without a
 * completed fetch, or no HTTP answer: settledResultUnseenPredicate, rules 2026-12-08.1).
 * A latest outcome that did not deliver keeps the host out.
 */
export async function readHostsWithPayeeClaim(db: Db): Promise<Set<string>> {
  const delivered = deliveredPredicate("pu");
  const held = heldReasonSql("pu");
  const raw = await db.execute(sql`
    WITH wallet_claimed_hosts AS (
      SELECT DISTINCT ${HOST_SQL} AS host,
             bool_or(
               vp.url IS NOT NULL
                 AND ${sql.raw(PAYEE_CLAIM_URL_HOST)} = ${HOST_SQL}
             ) AS host_bound
      FROM x402_endpoints e
      INNER JOIN verified_payees vp ON vp.wallet = e.pay_to
      WHERE e.pay_to IS NOT NULL
      GROUP BY 1
    ),
    latest AS (
      SELECT DISTINCT ON (${HOST_SQL})
        ${HOST_SQL} AS host,
        pu.status AS status,
        coalesce((${sql.raw(delivered)}), false) AS delivered,
        coalesce(trim((${sql.raw(held)})), '') <> '' AS held,
        coalesce((${sql.raw(settledResultUnseenPredicate("pu"))}), false) AS result_unseen
      FROM x402_l1_purchases pu
      JOIN x402_endpoints e ON e.id = pu.endpoint_id
      WHERE ${BASE_LISTING} AND ${BASE_ROW} AND pu.status IN (${COOLDOWN_LIST})
        AND ${sql.raw(publicPurchaseVisible("pu"))}
      ORDER BY ${HOST_SQL}, pu.attempted_at DESC, pu.id DESC
    )
    SELECT w.host
    FROM wallet_claimed_hosts w
    LEFT JOIN latest l ON l.host = w.host
    WHERE w.host_bound
       OR l.host IS NULL
       OR l.delivered
       OR l.held
       OR l.result_unseen`);
  return new Set(rowsOf(raw).map((r) => String(r.host)));
}
