// ============================================================
// vet402 Observatory L0 — public-page readers (design §5, §7).
//
// Read-only aggregation for /observatory pages. Two rules:
//
//  1. Missing-schema tolerant (all-company convention): deploying this code
//     before the migration must render an honest empty state, not a 500.
//
//  2. What these readers surface is FACTS with evidence attached — verdict
//     strings from the closed vocabulary, counts with their denominators.
//     The published verdict applies publishedVerdict() so a single fail
//     renders as `unverified` (legal multiple-measurement condition).
// ============================================================
import { and, desc, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { escapeLike } from "@/lib/util/like";
import { toIsoUtc } from "@/lib/util/iso-utc";
import {
  x402CatalogSnapshots,
  x402DelistingEvents,
  x402Endpoints,
  x402L0Probes,
  x402L1Purchases,
} from "@/lib/db/schema";
import { CATALOG_SOURCE } from "./catalog-source";
import { enrichCatalogSnapshot } from "./catalog-snapshot-status";
import { countEndpointsOnTemporaryHost } from "./catalog-endpoint-temporary-host";
import { catalogUsabilityOf, type CatalogUsability } from "./catalog-usability";
import { censusHostSql } from "./retest-sellers-sql";
import { readCdpPassFreshness } from "./catalog-freshness";
import { MIN_CONSECUTIVE_FAILS_TO_PUBLISH, publicProbeWord, publishedVerdict } from "./l0-verdict";
import { l0ReasonDetail, type L0ProbeDetail } from "./l0-reasons";
import { isOperatorPayTo } from "./operator";
import { isOperatorExclusionConfigured, operatorExclusionPredicate, operatorMatchPredicate } from "./operator-sql";
import { notSellerRetestRequestSourceSql } from "./seller-retest-requests";
import { chainIdentity, chainLabel, isMainnet, isTestnet, networkFilterIds, toCaip2 } from "./chains";
import {
  l1PublicAggregateMetricsSelectPlain,
  l1PublicAggregateStatusInClause,
  notDeliveryLedgerPurchaseSql,
  PAID_ATTEMPT_STATUSES,
} from "./l1-public-aggregate";
import { deliveredPredicate, heldReasonSql, inconclusivePredicate, inconclusiveSettledPredicate, judgedSettledCount } from "./delivery";
import {
  asyncResultPublicFromRow,
  asyncResultPublicSelectPlain,
  emptyAsyncResultFollowStats,
  emptySettledResultUnseenByAnswer,
  type AsyncResultFollowStats,
  type SettledResultUnseenByAnswer,
} from "./async-result-public";
import { emptyL1AnswerCheckStats, readL1AnswerCheckStats, type L1AnswerCheckStats } from "./answer-check/state-aggregate";
import { l2ReadingLabelOf, l2ReadingOf, type L2Detail } from "./l2-check";
// 2026-12-08.1: 結果未確認（202・HTTP なし）を率の分母から外す（/purchases の deliveryRatePct・チェーンごとの率）。
import { settledResultUnseenPredicate } from "./delivery";
import {
  settledTier,
  settledTierPredicate,
  settlementTimeWindowPredicate,
  type SettledTier,
} from "./settled-tier";
import {
  settledLateLinkedPredicate,
  circleGatewayBatchTx,
  settlementSourceOf,
  settlementSourceSql,
  type SettlementSource,
} from "./settlement-source";
import type { ObservatoryQuery, ObservatoryVerdict } from "./query";
import { UUID_RE } from "@/lib/validation/uuid";
import { pct1 } from "@/lib/util/pct";
import {
  l1FacilitatorIdSql,
  withUnknownFacilitatorBucket,
  type L1FacilitatorBucket,
} from "./l1-facilitator";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import {
  attachPurchaseStageFields,
  emptyPurchaseLifecycle,
  getPurchaseLifecycleCounts,
  loadRevokedAtByPurchaseId,
  purchaseRevokedAtSubquery,
  type PurchaseLifecycleCounts,
  type PurchaseStageKey,
} from "@/lib/observatory/purchase-stage";

export type ObservatoryListRow = {
  id: string;
  resourceKey: string;
  network: string | null;
  method: string | null;
  status: string;
  publishedVerdict: "pass" | "fail" | "unverified" | "withdrawn";
  lastProbedAt: Date | null;
  qualityCalls30d: number | null;
  /** L1 paid attempts that settled with a receipt (PAID_ATTEMPT_STATUSES denominator). 0 when never purchased. */
  l1Settled: number;
  /**
   * settled かつ有料リクエストが 2xx を返した件数（2026-09-04 監査 E・P0-3）。
   * settled は転送の確認、delivered は応答の到着。片方だけ出すと LP §2 の
   * L1 の定義（"Does payment settle and a response arrive?"）に対して偽になる。
   */
  l1Delivered: number;
  /** L1 paid attempts (same denominator as the endpoint page and State of x402). */
  l1Attempts: number;
};

export type ObservatoryOverview = {
  rows: ObservatoryListRow[];
  page: number;
  pageSize: number;
  totalEndpoints: number;
  /** Snapshot health of the latest ingest — shown so the reader can judge the data's completeness. */
  latestSnapshot: {
    snapshotDate: string;
    totalCount: number;
    fetchedCount: number;
  } | null;
  /** 同じ絞り込みの L0 判定の件数。図の母数はこれを使う（全台帳の合格率を絞り込みの上に出さない）。 */
  verdictCounts: { pass: number; fail: number; unverified: number; withdrawn: number; settledEndpoints: number };
};

/**
 * Longest search term folded into an ILIKE pattern. Same 80 as
 * parseObservatorySearchParams uses, restated here because this reader is
 * exported and a caller can hand it a `q` the parser never saw.
 */
const SEARCH_MAX_LENGTH = 80;

/**
 * `q` → an ILIKE pattern that matches it LITERALLY.
 *
 * WHY (2026-08-22 audit). This was `%${q}%` interpolated straight into
 * `ILIKE ${like}`. Not injection — the value is bound, always was — but `%`
 * and `_` are wildcards INSIDE a bound value, and neither they nor the length
 * were constrained on this path. `/observatory` is a keyless page, so a
 * pattern like `%_%_%_%_%_%…` over the endpoint table is a cheap way to make
 * the database do quadratic work on someone else's behalf. The page parser
 * caps the length and keeps `_` `%` `\` (a resource id may contain `_`).
 * escapeLike makes those characters literals for every caller of this reader.
 *
 * Escaped with backslash, which is Postgres's default LIKE escape character,
 * so no ESCAPE clause is needed at the call site.
 *
 * Exported for the test that pins the escaping — nothing else calls it.
 */
export function searchLikePattern(q: string | null): string | null {
  if (!q) return null;
  // 2026-09-02 UX 監査: 完全 URL（https://api.exa.ai/search）を貼ると 0 件だった。
  // resource_key は host+path なので、scheme と末尾スラッシュを剥がして照合する。
  const trimmed = q
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")
    .slice(0, SEARCH_MAX_LENGTH);
  if (trimmed.length === 0) return null;
  return `%${escapeLike(trimmed)}%`;
}

export async function getObservatoryOverview(
  options: Partial<ObservatoryQuery> = {},
): Promise<ObservatoryOverview> {
  const pageSize = Math.min(Math.max(options.pageSize ?? 40, 1), 100);
  const page = Math.max(options.page ?? 1, 1);
  const q = options.q ?? null;
  const network = options.network ?? null;
  const verdict = (options.verdict ?? null) as ObservatoryVerdict | null;
  const onlyReceipts = options.l1 === true;
  const db = getDb();
  const empty: ObservatoryOverview = {
    rows: [],
    page,
    pageSize,
    totalEndpoints: 0,
    latestSnapshot: null,
    verdictCounts: { pass: 0, fail: 0, unverified: 0, withdrawn: 0, settledEndpoints: 0 },
  };
  if (!db) return empty;

  const like = searchLikePattern(q);
  const networkIds = network ? networkFilterIds(network) : [];
  const networkList = networkIds.length > 0 ? sql.join(networkIds.map((id) => sql`${id}`), sql`, `) : null;
  const paidStatuses = sql.join(PAID_ATTEMPT_STATUSES.map((st) => sql`${st}`), sql`, `);
  const verdictCase = sql`(
    CASE
      WHEN (lp.verdicts)[1] = 'pass' THEN 'pass'
      WHEN (
        SELECT count(*) FROM unnest(lp.verdicts) WITH ORDINALITY AS u(x, n)
        WHERE n <= ${MIN_CONSECUTIVE_FAILS_TO_PUBLISH} AND x = 'fail'
      ) = ${MIN_CONSECUTIVE_FAILS_TO_PUBLISH} AND e.status = 'delisted' THEN 'withdrawn'
      WHEN (
        SELECT count(*) FROM unnest(lp.verdicts) WITH ORDINALITY AS u(x, n)
        WHERE n <= ${MIN_CONSECUTIVE_FAILS_TO_PUBLISH} AND x = 'fail'
      ) = ${MIN_CONSECUTIVE_FAILS_TO_PUBLISH} THEN 'fail'
      ELSE 'unverified'
    END
  )`;
  // q・network・l1 のあと。合格率の pass / fail / unverified / withdrawn はここで取る。verdict は表の行と頁の総数だけ。
  // 売り手依頼の行（2026-10-30）は観測所の一覧と件数に載せない（購入は /sellers と公開の行に普通どおり出る）。
  const overviewSellerExclusion = notSellerRetestRequestSourceSql();
  const scopeFilters = sql`
    AND ${overviewSellerExclusion}
    ${like ? sql`AND e.resource_key ILIKE ${like}` : sql``}
    ${
      networkList
        ? sql`AND (
            e.network IN (${networkList})
            OR EXISTS (
              SELECT 1 FROM x402_l1_purchases pn
              WHERE pn.endpoint_id = e.id
                AND pn.network IN (${networkList})
                AND pn.status IN (${paidStatuses})
                AND ${sql.raw(publicPurchaseVisible("pn"))}
            )
          )`
        : sql``
    }
    ${onlyReceipts ? sql`AND COALESCE(l1.l1_settled, 0) >= 1` : sql``}
  `;
  const tableVerdict = verdict ? sql`AND ${verdictCase} = ${verdict}` : sql``;
  const countedVerdict = verdict ? sql`${verdictCase} = ${verdict}` : sql`TRUE`;

  // 2026-09-02 導線監査 F2: 受領証つきの行がどれか一覧から分からなかった。endpoint ごとの
  // L1 を同じ分母（PAID_ATTEMPT_STATUSES）で数える——endpoint 頁・State of x402 と食い違わない。
  const l1Lateral = sql`
    LEFT JOIN LATERAL (
      SELECT count(*) FILTER (WHERE p.status = 'settled')::int AS l1_settled,
             count(*) FILTER (WHERE ${sql.raw(deliveredPredicate("p"))})::int AS l1_delivered,
             count(*)::int AS l1_attempts
      FROM x402_l1_purchases p
      WHERE p.endpoint_id = e.id
        AND p.status IN (${paidStatuses})
        AND ${sql.raw(publicPurchaseVisible("p"))}
        ${networkList ? sql`AND p.network IN (${networkList})` : sql``}
    ) l1 ON true
  `;

  const lateral = sql`
    LEFT JOIN LATERAL (
      SELECT array_agg(v.verdict) AS verdicts, max(v.probed_at) AS last_probed_at
      FROM (
        SELECT verdict, probed_at FROM x402_l0_probes p
        WHERE p.endpoint_id = e.id
        ORDER BY probed_at DESC, id DESC
        LIMIT ${MIN_CONSECUTIVE_FAILS_TO_PUBLISH}
      ) v
    ) lp ON true
  `;

  try {
    const countRaw = await db.execute(sql`
      SELECT count(*) FILTER (WHERE ${countedVerdict})::int AS n,
             count(*) FILTER (WHERE ${verdictCase} = 'pass')::int AS n_pass,
             count(*) FILTER (WHERE ${verdictCase} = 'fail')::int AS n_fail,
             count(*) FILTER (WHERE ${verdictCase} = 'unverified')::int AS n_unverified,
             count(*) FILTER (WHERE ${verdictCase} = 'withdrawn')::int AS n_withdrawn,
             count(*) FILTER (WHERE COALESCE(l1.l1_settled, 0) >= 1)::int AS n_settled
      FROM x402_endpoints e
      ${lateral}
      ${l1Lateral}
      WHERE true
      ${scopeFilters}
    `);
    const countList = (Array.isArray(countRaw) ? countRaw : (countRaw as { rows?: unknown[] }).rows ?? []) as Record<
      string,
      unknown
    >[];
    const totalEndpoints = Number(countList[0]?.n ?? 0);
    const verdictCounts = {
      pass: Number(countList[0]?.n_pass ?? 0),
      fail: Number(countList[0]?.n_fail ?? 0),
      unverified: Number(countList[0]?.n_unverified ?? 0),
      withdrawn: Number(countList[0]?.n_withdrawn ?? 0),
      settledEndpoints: Number(countList[0]?.n_settled ?? 0),
    };

    const raw = await db.execute(sql`
      SELECT e.id, e.resource_key, e.network, e.method, e.status,
             e.quality_calls_30d,
             lp.verdicts AS verdicts,
             lp.last_probed_at AS last_probed_at,
             COALESCE(l1.l1_settled, 0) AS l1_settled,
             COALESCE(l1.l1_delivered, 0) AS l1_delivered,
             COALESCE(l1.l1_attempts, 0) AS l1_attempts
      FROM x402_endpoints e
      ${lateral}
      ${l1Lateral}
      WHERE true
      ${scopeFilters}
      ${tableVerdict}
      -- 2026-09-02 UX 監査: 既定表示（呼出量順）は上位 20 行が全部 unverified で、初見の人が
      -- 「測れていない製品」と読んだ。測定済み（pass / fail）を先に並べ、その中を呼出量順にする。
      -- verdict で絞っているときは元の並び（全行同じ判定なので同じ結果）。
      -- 2026-09-02 導線監査 F2: その前に受領証あり（L1 settled ≥ 1）を置く。
      ORDER BY (CASE WHEN COALESCE(l1.l1_settled, 0) >= 1 THEN 0 ELSE 1 END) ASC, (
        CASE
          WHEN (lp.verdicts)[1] = 'pass' THEN 0
          WHEN (
            SELECT count(*) FROM unnest(lp.verdicts) WITH ORDINALITY AS u(x, n)
            WHERE n <= ${MIN_CONSECUTIVE_FAILS_TO_PUBLISH} AND x = 'fail'
          ) = ${MIN_CONSECUTIVE_FAILS_TO_PUBLISH} THEN 0
          ELSE 1
        END
      ) ASC, e.quality_calls_30d DESC NULLS LAST, e.resource_key ASC
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
    `);
    const list = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as Record<
      string,
      unknown
    >[];

    const rows: ObservatoryListRow[] = list.map((r) => ({
      id: String(r.id),
      resourceKey: String(r.resource_key),
      network: (r.network as string | null) ?? null,
      method: (r.method as string | null) ?? null,
      status: String(r.status),
      publishedVerdict: publicProbeWord(String(r.status), ((r.verdicts as string[] | null) ?? []) as string[]),
      lastProbedAt: r.last_probed_at ? new Date(String(r.last_probed_at)) : null,
      qualityCalls30d:
        r.quality_calls_30d === null || r.quality_calls_30d === undefined
          ? null
          : Number(r.quality_calls_30d),
      l1Settled: Number(r.l1_settled ?? 0),
      l1Delivered: Number(r.l1_delivered ?? 0),
      l1Attempts: Number(r.l1_attempts ?? 0),
    }));

    const [snap] = await db
      .select({
        snapshotDate: x402CatalogSnapshots.snapshotDate,
        totalCount: x402CatalogSnapshots.totalCount,
        fetchedCount: x402CatalogSnapshots.fetchedCount,
      })
      .from(x402CatalogSnapshots)
      // 2026-09-19: source を固定しないと、同じ日付の行が source ごとに 1 本ずつ
      // 書かれている（Bazaar と mpp_directory）ので LIMIT 1 がどちらを返すか決まらない。
      // 主カタログ（Bazaar）の取得健全性だけをここで出す——別カタログの「取得が不完全」を
      // 主カタログの件数に貼るのが、直そうとしている不具合そのもの。
      .where(eq(x402CatalogSnapshots.source, CATALOG_SOURCE))
      .orderBy(
        desc(x402CatalogSnapshots.snapshotDate),
        desc(x402CatalogSnapshots.fetchedCount),
        desc(x402CatalogSnapshots.totalCount),
        desc(x402CatalogSnapshots.id),
      )
      .limit(1);

    return { rows, page, pageSize, totalEndpoints, latestSnapshot: snap ?? null, verdictCounts };
  } catch (error) {
    if (isMissingSchemaError(error)) return empty;
    throw error;
  }
}

export type EndpointDetail = {
  endpoint: {
    id: string;
    resourceKey: string;
    resourceUrl: string;
    source: string;
    method: string | null;
    network: string | null;
    payTo: string | null;
    priceAmount: string | null;
    priceAsset: string | null;
    description: string | null;
    status: string;
    firstSeenAt: Date | null;
    lastSeenAt: Date | null;
    delistedAt: Date | null;
    qualityCalls30d: number | null;
    qualityPayers30d: number | null;
    /** True when this is vet402's OWN endpoint (operator payTo). Shown for
     * transparency, excluded from the aggregate rates — vet402 is never a
     * neutral third party in its own measurements. */
    isOperatorEndpoint: boolean;
  };
  publishedVerdict: "pass" | "fail" | "unverified" | "withdrawn";
  /** 直近プローブからの経過日数（表示時点・UTC）。未測定なら null。データ層で計算する（描画は純粋に保つ）。 */
  lastProbedAgeDays: number | null;
  probes: {
    probedAt: Date | null;
    method: string;
    verdict: string;
    httpStatus: number | null;
    latencyMs: number | null;
    failReason: string | null;
    /** 2026-09-29: 理由の 1 行説明（l0-reasons.ts l0ReasonDetail）。pass・記録なしは null。 */
    reasonDetail: string | null;
  }[];
  events: {
    eventType: string;
    detectedOn: string;
    prevValue: unknown;
    newValue: unknown;
    createdAt: Date | null;
  }[];
  /** L1 paid-purchase summary — attempts vs settles vs deliveries (the "n回中m回貫通" figure). */
  l1: PaidAttemptTotals;
  purchases: {
    attemptedAt: Date | null;
    status: string;
    amountUnits: string | null;
    /** 払った資産。 */
    asset?: string | null;
    txHash: string | null;
    /** この購入が払った鎖（x402_l1_purchases.network）。null の行は記録頁がカタログの network に戻す。 */
    network: string | null;
    httpStatusPaid: number | null;
    latencyMs: number | null;
    l2Schema: string | null;
    /** 2026-09-29 監査 7 周目: l2Schema を今の読み方で読み直した値（l2-check.ts l2ReadingOf・判定と export.csv の l2_reading と同じ）。 */
    l2Reading: string | null;
    /** 2026-11-13: 記録頁の表示語（export の l2_reading は変えない）。 */
    l2ReadingLabel: string | null;
    /**
     * settled 行の証拠強度（2026-09-05 監査 S-4 / S-17）。settled 以外は null。
     * 分類は settled-tier.ts が単独で持ち、描画は純粋に保つ。
     */
    settledTier: SettledTier | null;
    /**
     * その行の tx を名指したのは売り手のレシートか、vet402 の決済索引か（2026-09-20）。tx の無い行は null。
     * 規則は settlement-source.ts。内部の印（raw_response_meta.lateSettlement）は出さず、結論だけ出す。
     */
    settlementSource: SettlementSource | null;
    /**
     * Circle Gateway の行が決済されたバッチ tx（2026-11-02 文言監査 H7）。共有の tx なので txHash には置かない。
     * settled の Gateway 行だけ。それ以外は null。
     */
    gatewayBatchTx: string | null;
    /** B1: public lifecycle stage for this purchase row. */
    stage: PurchaseStageKey;
    /** B1: when the row left settled via correction_log (UTC ISO8601). */
    revokedAt: string | null;
  }[];
} | null;

/**
 * 受領証の行に強度ラベルを載せる。列（auth_nonce / settlement_verified）は
 * 公開面へは出さない——出すのは「その tx がこの購入のものと言えるか」という結論だけ。
 */
export function withSettledTier<
  T extends {
    status: string;
    txHash: string | null;
    network: string | null;
    authNonce: string | null;
    settlementVerified: boolean | null;
    lateSettlement: unknown;
    circleGateway: unknown;
    l2Schema: string | null;
    l2Detail: unknown;
    l2BodyHead: string | null;
    l2ContentType: string | null;
    answerCheck?: unknown;
  },
>(
  rows: T[],
  declaredSchema: unknown,
): (Omit<T, "authNonce" | "settlementVerified" | "lateSettlement" | "circleGateway" | "l2Detail" | "l2BodyHead" | "l2ContentType" | "answerCheck"> & {
  settledTier: SettledTier | null;
  settlementSource: SettlementSource | null;
  gatewayBatchTx: string | null;
  l2Reading: string | null;
  l2ReadingLabel: string | null;
})[] {
  return rows.map(({ authNonce, settlementVerified, lateSettlement, circleGateway, l2Detail, l2BodyHead, l2ContentType, answerCheck, ...rest }) => {
    const l2Reading =
      rest.l2Schema === null
        ? null
        : l2ReadingOf(
            { l2Schema: rest.l2Schema, l2Detail, bodyHead: l2BodyHead, contentType: l2ContentType },
            declaredSchema,
            { answerCheck },
          );
    return {
      ...rest,
      settledTier: settledTier({ status: rest.status, authNonce, settlementVerified, network: rest.network }),
      settlementSource: settlementSourceOf({ txHash: rest.txHash, lateSettlement, circleGateway }),
      gatewayBatchTx: rest.status === "settled" ? circleGatewayBatchTx(circleGateway) : null,
      // 2026-09-29 監査 7 周目: 判定・export.csv の l2_reading と同じ読み直し（l2Schema は記録した値のまま）。本文の先頭は出さない。
      l2Reading,
      l2ReadingLabel:
        l2Reading === null
          ? null
          : l2ReadingLabelOf(l2Reading, { l2Detail: l2Detail as Pick<L2Detail, "declarationHash" | "liveOutputExample"> | null }, declaredSchema),
    };
  });
}

/**
 * A "paid attempt" is one where money actually moved (or was committed): the
 * seller answered 402, we signed, and the on-chain settlement either succeeded
 * (`settled`), failed after the paid retry (`settle_failed`), delivered
 * goods with no receipt header (`delivered_no_receipt`), or came back with a
 * settlement claim whose transaction id is not even well-formed
 * (`settle_claimed_unverifiable`, 2026-08-23). Every other status —
 * `budget_denied` (our own daily-cap throttle), `request_error`, `no_402`,
 * `no_eligible_accept`, `price_mismatch`, `payto_mismatch`,
 * `payto_operator_self`, `over_cap`, `halted` (the runtime spending kill
 * switch stopped the batch before signing), `in_flight` — is NOT a
 * paid attempt: no payment happened, so it must never enter a seller's
 * settle-rate denominator. This is the SAME set the /observatory/state
 * aggregate uses (getObservatoryStats), so the per-endpoint receipt page, the
 * purchases API, and the network-wide State of x402 can never disagree on what
 * "attempts" means.
 */
export { PAID_ATTEMPT_STATUSES } from "./l1-public-aggregate";

/**
 * Authoritative attempt/settled counts for one endpoint, over the full history
 * (not the truncated display window). Counts in SQL so a seller with >100
 * receipts still reports a true total.
 */
/**
 * 判定を保留にした行の理由別件数（2026-09-17 Issue #29・delivery.ts の HeldReason）。
 * 3 つの和は inconclusive と必ず等しい。
 */
export type InconclusiveByReason = {
  /** settled かつ有料応答 4xx（2026-09-05 からの既存規則）。 */
  settled4xx: number;
  /** 決済レシートなし（settle_failed・tx なし）で有料応答 4xx（402 を除く）。 */
  unsettled4xx: number;
  /** 我々の購入元ウォレットの資金切れ期間に 402 か 5xx が返った行。 */
  payerUnfunded: number;
};

export type PaidAttemptTotals = {
  attempts: number;
  settled: number;
  delivered: number;
  /** 売り手の不履行として数えない署名済み試行（settled とは限らない）。 */
  inconclusive: number;
  /** inconclusive のうち settled のもの。delivered の分母から外す。 */
  inconclusiveSettled: number;
  /**
   * 2026-12-08.1: settled のうち 202 Accepted か HTTP なし（vet402 が結果を見届けていない・settledResultUnseenPredicate）。
   * delivered の分母から外す。inconclusiveSettled と重ならない。
   */
  settledResultUnseen: number;
  inconclusiveByReason: InconclusiveByReason;
};

const EMPTY_PAID_TOTALS: PaidAttemptTotals = {
  attempts: 0,
  settled: 0,
  delivered: 0,
  inconclusive: 0,
  inconclusiveSettled: 0,
  settledResultUnseen: 0,
  inconclusiveByReason: { settled4xx: 0, unsettled4xx: 0, payerUnfunded: 0 },
};

/**
 * countPaidAttempts と同じ数を、同じ絞り込み（出品・PAID_ATTEMPT_STATUSES・公開）で 1 つの json にする式（2026-12-22 費用の第2段 P2）。
 * 外の文の行に依らない副問い合わせなので Postgres は 1 回だけ評価する（InitPlan）。記録頁の購入 20 件の文に列として載せ、
 * 件数の 1 本を省く。購入が 0 件なら外の文は 0 行で、そのとき数は全部 0（＝EMPTY_PAID_TOTALS）。
 */
function paidAttemptTotalsJsonSql(id: string) {
  const a = "tp";
  return sql`(SELECT json_build_object(
      'attempts', count(*)::int,
      'settled', count(*) filter (where ${sql.raw(a)}.status = 'settled')::int,
      'delivered', count(*) filter (where ${sql.raw(deliveredPredicate(a))})::int,
      'inconclusive', count(*) filter (where ${sql.raw(inconclusivePredicate(a))})::int,
      'settled4xx', count(*) filter (where (${sql.raw(heldReasonSql(a))}) = 'settled_4xx')::int,
      'unsettled4xx', count(*) filter (where (${sql.raw(heldReasonSql(a))}) = 'unsettled_4xx')::int,
      'payerUnfunded', count(*) filter (where (${sql.raw(heldReasonSql(a))}) = 'payer_unfunded')::int,
      'settledResultUnseen', count(*) filter (where ${sql.raw(settledResultUnseenPredicate(a))})::int)
    FROM x402_l1_purchases ${sql.raw(a)}
    WHERE ${sql.raw(a)}.endpoint_id = ${id}::uuid
      AND ${sql.raw(a)}.status IN (${sql.join(PAID_ATTEMPT_STATUSES.map((st) => sql`${st}`), sql`, `)})
      AND ${sql.raw(publicPurchaseVisible(a))})`;
}

/** countPaidAttempts の行（または paidAttemptTotalsJsonSql の json）から PaidAttemptTotals を組む。 */
function paidAttemptTotalsOf(row: Record<string, unknown> | undefined): PaidAttemptTotals {
  return {
    attempts: Number(row?.attempts ?? 0),
    settled: Number(row?.settled ?? 0),
    delivered: Number(row?.delivered ?? 0),
    inconclusive: Number(row?.inconclusive ?? 0),
    inconclusiveSettled: Number(row?.settled4xx ?? 0),
    settledResultUnseen: Number(row?.settledResultUnseen ?? 0),
    inconclusiveByReason: {
      settled4xx: Number(row?.settled4xx ?? 0),
      unsettled4xx: Number(row?.unsettled4xx ?? 0),
      payerUnfunded: Number(row?.payerUnfunded ?? 0),
    },
  };
}

function jsonObjectOf(v: unknown): Record<string, unknown> | undefined {
  const o = typeof v === "string" ? (JSON.parse(v) as unknown) : v;
  return o && typeof o === "object" ? (o as Record<string, unknown>) : undefined;
}

export async function countPaidAttempts(
  db: NonNullable<ReturnType<typeof getDb>>,
  id: string,
): Promise<PaidAttemptTotals> {
  const [row] = await db
    .select({
      attempts: sql<number>`count(*)::int`,
      settled: sql<number>`count(*) filter (where ${x402L1Purchases.status} = 'settled')::int`,
      delivered: sql<number>`count(*) filter (where ${sql.raw(deliveredPredicate("x402_l1_purchases"))})::int`,
      // 2026-09-05: 支払い後 4xx は「我々が要求を正しく組めなかった」可能性が消せない。
      // delivered の判定から外して保留にする（delivery.ts が規則の正典）。
      inconclusive: sql<number>`count(*) filter (where ${sql.raw(inconclusivePredicate("x402_l1_purchases"))})::int`,
      // 2026-09-17 Issue #29: 決済レシートなしの 4xx と資金切れ期間の 402・5xx も保留に入る。
      // 理由別に出す（和は inconclusive）。
      settled4xx: sql<number>`count(*) filter (where (${sql.raw(heldReasonSql("x402_l1_purchases"))}) = 'settled_4xx')::int`,
      unsettled4xx: sql<number>`count(*) filter (where (${sql.raw(heldReasonSql("x402_l1_purchases"))}) = 'unsettled_4xx')::int`,
      payerUnfunded: sql<number>`count(*) filter (where (${sql.raw(heldReasonSql("x402_l1_purchases"))}) = 'payer_unfunded')::int`,
      settledResultUnseen: sql<number>`count(*) filter (where ${sql.raw(settledResultUnseenPredicate("x402_l1_purchases"))})::int`,
    })
    .from(x402L1Purchases)
        .where(
          and(
            eq(x402L1Purchases.endpointId, id),
            inArray(x402L1Purchases.status, [...PAID_ATTEMPT_STATUSES]),
            sql`${sql.raw(publicPurchaseVisible("x402_l1_purchases"))}`,
          ),
        );
  return paidAttemptTotalsOf(row);
}

/**
 * getEndpointWithNetwork（resolve/lookup.ts の ENDPOINT_SELECT）が読む列を、記録頁の本体が読んだ同じ行から写したもの。
 * 列の式は ENDPOINT_SELECT と同じ（coalesce・timestamptz::text）。2026-12-22 費用の第2段 P2（判定カードの出品の読みを省く）。
 */
export type EndpointLookupRow = {
  observatory_id: string;
  endpoint_hash: string | null;
  resource_id: string | null;
  canonical_url: string;
  method: string;
  payee_id: string | null;
  status: string;
  first_seen: string | null;
  last_seen: string | null;
  network: string | null;
};

export async function getEndpointDetail(id: string): Promise<EndpointDetail> {
  return (await readEndpointDetailWithLookup(id))?.detail ?? null;
}

/**
 * getEndpointDetail と同じ答えに、判定カードが読む出品の行（EndpointLookupRow）を添える。文の数は getEndpointDetail と同じ。
 * alongside は出品の行の直後に、残りの読みと同時に始める。投げない処理だけを渡す。
 */
export async function readEndpointDetailWithLookup(
  id: string,
  alongside?: (resourceKey: string) => Promise<unknown>,
): Promise<{ detail: NonNullable<EndpointDetail>; lookup: EndpointLookupRow } | null> {
  if (!UUID_RE.test(id)) return null;
  const db = getDb();
  if (!db) return null;

  try {
    const [e] = await db
      .select({
        ...getTableColumns(x402Endpoints),
        lookupFirstSeen: sql<string | null>`${x402Endpoints.firstSeenAt}::text`,
        lookupLastSeen: sql<string | null>`${x402Endpoints.lastSeenAt}::text`,
      })
      .from(x402Endpoints)
      .where(eq(x402Endpoints.id, id))
      .limit(1);
    if (!e) return null;

    const probesPromise = db
      .select({
        probedAt: x402L0Probes.probedAt,
        method: x402L0Probes.method,
        verdict: x402L0Probes.verdict,
        httpStatus: x402L0Probes.httpStatus,
        latencyMs: x402L0Probes.latencyMs,
        failReason: x402L0Probes.failReason,
        // 2026-09-29: 理由の説明に要る記録だけを取り出す（本文の先頭そのものは出さない）。
        envelope: sql<L0ProbeDetail["envelope"]>`${x402L0Probes.rawResponseMeta}->'envelope'`,
        declared: sql<L0ProbeDetail["declared"]>`${x402L0Probes.rawResponseMeta}->'declared'`,
        offered: sql<L0ProbeDetail["offered"]>`${x402L0Probes.rawResponseMeta}->'offered'`,
        legacyProbe: sql<boolean | null>`NOT (coalesce(${x402L0Probes.rawResponseMeta}, '{}'::jsonb) ? 'bodyBytes')`,
        legacyLongEnvelope: sql<boolean | null>`(length(${x402L0Probes.rawResponseMeta}->>'bodyHead') >= 500 AND (${x402L0Probes.rawResponseMeta}->>'bodyHead') ~ '"(x402Version|accepts)"')`,
      })
      .from(x402L0Probes)
      .where(eq(x402L0Probes.endpointId, id))
      .orderBy(desc(x402L0Probes.probedAt), desc(x402L0Probes.id))
      .limit(30);

    const eventsPromise = db
      .select({
        eventType: x402DelistingEvents.eventType,
        detectedOn: x402DelistingEvents.detectedOn,
        prevValue: x402DelistingEvents.prevValue,
        newValue: x402DelistingEvents.newValue,
        createdAt: x402DelistingEvents.createdAt,
      })
      .from(x402DelistingEvents)
      .where(eq(x402DelistingEvents.endpointId, id))
      .orderBy(desc(x402DelistingEvents.createdAt))
      .limit(30);

    const purchasesPromise = (async (): Promise<{
      purchases: NonNullable<EndpointDetail>["purchases"];
      l1Totals: PaidAttemptTotals;
    }> => {
      // L1 history is additive and may predate its migration — tolerate absence.
      let purchases: NonNullable<EndpointDetail>["purchases"] = [];
      let l1Totals: PaidAttemptTotals = EMPTY_PAID_TOTALS;
      try {
        const raw = await db
          .select({
            id: x402L1Purchases.id,
            attemptedAt: x402L1Purchases.attemptedAt,
            status: x402L1Purchases.status,
            amountUnits: x402L1Purchases.amountUnits,
            asset: x402L1Purchases.asset,
            txHash: x402L1Purchases.txHash,
            network: x402L1Purchases.network,
            httpStatusPaid: x402L1Purchases.httpStatusPaid,
            latencyMs: x402L1Purchases.latencyMs,
            l2Schema: x402L1Purchases.l2Schema,
            authNonce: x402L1Purchases.authNonce,
            settlementVerified: x402L1Purchases.settlementVerified,
            payloadNonEmpty: x402L1Purchases.payloadNonEmpty,
            lateSettlement: sql<unknown>`${x402L1Purchases.rawResponseMeta}->'lateSettlement'`,
            circleGateway: sql<unknown>`${x402L1Purchases.rawResponseMeta}->'circleGateway'`,
            l2Detail: sql<unknown>`CASE WHEN jsonb_typeof(${x402L1Purchases.rawResponseMeta}) = 'object' THEN ${x402L1Purchases.rawResponseMeta}->'l2' END`,
            l2BodyHead: sql<string | null>`CASE WHEN ${x402L1Purchases.l2Schema} = 'mismatch' AND jsonb_typeof(${x402L1Purchases.rawResponseMeta}) = 'object' THEN left(${x402L1Purchases.rawResponseMeta}->>'bodyHead', 500) END`,
            l2ContentType: sql<string | null>`CASE WHEN jsonb_typeof(${x402L1Purchases.rawResponseMeta}) = 'object' THEN left(${x402L1Purchases.rawResponseMeta}->>'contentType', 60) END`,
            answerCheck: sql<unknown>`CASE WHEN jsonb_typeof(${x402L1Purchases.rawResponseMeta}) = 'object' THEN ${x402L1Purchases.rawResponseMeta}->'answerCheck' END`,
            // 2026-12-22 費用の第2段 P2: 取り消しの時刻（loadRevokedAtByPurchaseId と同じ条件）と件数（countPaidAttempts と同じ数）を
            // この文の列で読み、別の 2 本を省く。返す形は前と同じ。
            revokedAtRaw: sql<string | Date | null>`${sql.raw(purchaseRevokedAtSubquery("x402_l1_purchases"))}`,
            paidTotals: sql<unknown>`${paidAttemptTotalsJsonSql(id)}`,
          })
          .from(x402L1Purchases)
          .where(
            and(
              eq(x402L1Purchases.endpointId, id),
              inArray(x402L1Purchases.status, [...PAID_ATTEMPT_STATUSES]),
              sql`${sql.raw(publicPurchaseVisible("x402_l1_purchases"))}`,
            ),
          )
          .orderBy(desc(x402L1Purchases.attemptedAt))
          .limit(20);
        const revoked = new Map<string, string>();
        for (const r of raw) {
          const iso = toIsoUtc(r.revokedAtRaw);
          if (iso) revoked.set(r.id, iso);
        }
        purchases = attachPurchaseStageFields(
          withSettledTier(
            raw.map(({ id: _id, payloadNonEmpty: _p, revokedAtRaw: _r, paidTotals: _t, ...row }) => row),
            e.declaredSchema,
          ).map((p, i) => ({
            ...p,
            id: raw[i]!.id,
            payloadNonEmpty: raw[i]!.payloadNonEmpty,
            authNonce: raw[i]!.authNonce,
          })),
          revoked,
        );
        // 購入が 0 件なら件数も全部 0（同じ絞り込み）。
        l1Totals = paidAttemptTotalsOf(raw.length > 0 ? jsonObjectOf(raw[0]!.paidTotals) : undefined);
      } catch (error) {
        if (!isMissingSchemaError(error)) throw error;
      }
      return { purchases, l1Totals };
    })();

    const [probes, events, purchaseBlock] = await Promise.all([probesPromise, eventsPromise, purchasesPromise, alongside?.(e.resourceKey)]);
    const { purchases, l1Totals } = purchaseBlock;

    const lookup: EndpointLookupRow = {
      observatory_id: e.id,
      endpoint_hash: e.endpointHash,
      resource_id: e.resourceId,
      canonical_url: e.canonicalUrl ?? e.resourceUrl,
      method: e.method ?? "GET",
      payee_id: e.payeeId,
      status: e.status,
      first_seen: e.lookupFirstSeen,
      last_seen: e.lookupLastSeen,
      network: e.network,
    };
    const detail: NonNullable<EndpointDetail> = {
      l1: l1Totals,
      purchases,
      endpoint: {
        id: e.id,
        resourceKey: e.resourceKey,
        resourceUrl: e.resourceUrl,
        source: e.source,
        method: e.method,
        network: e.network,
        payTo: e.payTo,
        priceAmount: e.priceAmount,
        priceAsset: e.priceAsset,
        description: e.description,
        status: e.status,
        firstSeenAt: e.firstSeenAt,
        lastSeenAt: e.lastSeenAt,
        delistedAt: e.delistedAt,
        qualityCalls30d: e.qualityCalls30d,
        qualityPayers30d: e.qualityPayers30d,
        isOperatorEndpoint: isOperatorPayTo(e.payTo),
      },
      publishedVerdict: publicProbeWord(e.status, probes.map((p) => p.verdict)),
      // 2026-09-29 敵対的監査 4 周目: 経過 24 時間で丸めていたので、09-28 16:40 UTC の probe を 09-29 00:22 UTC に
      // 「today」と出していた。UTC の暦日の差で数える（09-28 の probe は 09-29 に 1）。
      lastProbedAgeDays: probes[0]?.probedAt ? utcCalendarDaysBetween(probes[0].probedAt, new Date()) : null,
      // 2026-09-29: 理由の 1 行だけを渡す（取り出した記録そのものは頁に渡さない）。
      probes: probes.map(({ envelope, declared, offered, legacyProbe, legacyLongEnvelope, ...p }) => ({
        ...p,
        reasonDetail: l0ReasonDetail({ ...p, envelope, declared, offered, legacyProbe, legacyLongEnvelope }),
      })),
      events,
    };
    return { detail, lookup };
  } catch (error) {
    if (isMissingSchemaError(error)) return null;
    throw error;
  }
}

export type EndpointPurchases = {
  endpointId: string;
  resourceKey: string;
  resourceUrl: string;
  network: string | null;
  status: string;
  /** Paid-attempt series (PAID_ATTEMPT_STATUSES), newest first — includes settle_failed (facts, not wins), excludes our own budget_denied / request_error. */
  purchases: NonNullable<EndpointDetail>["purchases"];
  attemptCount: number;
  settledCount: number;
  /**
   * settled かつ 2xx（2026-09-04 監査 E・P0-3）。settledCount との差が
   * 「金は動いたが品が来ていない」件数で、この差を出さずに settled だけを
   * 報告していたのが事故だった。
   */
  deliveredCount: number;
  /**
   * **判定を保留にした署名済み試行の件数**（2026-09-05・2026-09-17 拡張）。「売り手が
   * 納品しなかった」ではない。settled かつ 4xx、決済レシートなしの 4xx（402 以外）、
   * 我々の資金切れ期間の 402・5xx。規則は delivery.ts が持ち、/decision の
   * facts.l1.n_inconclusive と同じ集合。
   */
  inconclusiveCount: number;
  /** inconclusiveCount のうち settled のもの（deliveryRatePct の分母から外す分）。 */
  inconclusiveSettledCount: number;
  /**
   * 2026-12-08.1: settled のうち 202 Accepted か HTTP の答えが無い行（vet402 が結果を見届けていない）。
   * 売り手の不履行に数えず、deliveryRatePct の分母から外す。
   */
  settledResultUnseenCount: number;
  /** 理由別の内訳。和は inconclusiveCount。 */
  inconclusiveByReason: InconclusiveByReason;
  /** settled/attempts to one decimal; null when there are no attempts (0/0 is not a rate). */
  settleRatePct: number | null;
  /**
   * delivered / (settled - inconclusiveSettled - settledResultUnseen) を一桁で。**分母は判定できた settled だけ**
   * （保留にした行を分母に残すと、保留のはずのものが不履行として率に効く）。
   * 判定できた行が 0 件なら null——0/0 は率ではない。
   */
  deliveryRatePct: number | null;
} | null;

/**
 * The receipt series for one endpoint, as data (要件定義v2 2026-08-14 §2.1-1).
 * Same facts the /observatory/e/[id] page renders — aggregation lives HERE so
 * the page and the public API can never disagree. Returns null for an unknown
 * id and for a malformed id (never touches the DB on the latter).
 */
export type EndpointL0BadgeSummary = {
  catalogStatus: string;
  probeVerdictsNewestFirst: string[];
  lastProbedAt: Date | null;
};

/** L0 facts for the receipt badge when there are no paid attempts. null if the endpoint is unknown. */
export async function getEndpointL0BadgeSummary(id: string): Promise<EndpointL0BadgeSummary | null> {
  if (!UUID_RE.test(id)) return null;
  const db = getDb();
  if (!db) return null;
  try {
    const [e] = await db
      .select({ status: x402Endpoints.status })
      .from(x402Endpoints)
      .where(eq(x402Endpoints.id, id))
      .limit(1);
    if (!e) return null;
    const probes = await db
      .select({ verdict: x402L0Probes.verdict, probedAt: x402L0Probes.probedAt })
      .from(x402L0Probes)
      .where(eq(x402L0Probes.endpointId, id))
      .orderBy(desc(x402L0Probes.probedAt), desc(x402L0Probes.id))
      .limit(30);
    return {
      catalogStatus: e.status,
      probeVerdictsNewestFirst: probes.map((p) => p.verdict),
      lastProbedAt: probes[0]?.probedAt ?? null,
    };
  } catch (error) {
    if (isMissingSchemaError(error)) return null;
    throw error;
  }
}

export async function getEndpointPurchases(id: string): Promise<EndpointPurchases> {
  if (!UUID_RE.test(id)) return null;
  const db = getDb();
  if (!db) return null;

  try {
    const [e] = await db
      .select({
        id: x402Endpoints.id,
        resourceKey: x402Endpoints.resourceKey,
        resourceUrl: x402Endpoints.resourceUrl,
        network: x402Endpoints.network,
        status: x402Endpoints.status,
        declaredSchema: x402Endpoints.declaredSchema,
      })
      .from(x402Endpoints)
      .where(eq(x402Endpoints.id, id))
      .limit(1);
    if (!e) return null;

    let purchases: NonNullable<EndpointDetail>["purchases"] = [];
    let totals: PaidAttemptTotals = EMPTY_PAID_TOTALS;
    try {
      const raw = await db
        .select({
          id: x402L1Purchases.id,
          attemptedAt: x402L1Purchases.attemptedAt,
          status: x402L1Purchases.status,
          amountUnits: x402L1Purchases.amountUnits,
          asset: x402L1Purchases.asset,
          txHash: x402L1Purchases.txHash,
          network: x402L1Purchases.network,
          httpStatusPaid: x402L1Purchases.httpStatusPaid,
          latencyMs: x402L1Purchases.latencyMs,
          l2Schema: x402L1Purchases.l2Schema,
          authNonce: x402L1Purchases.authNonce,
          settlementVerified: x402L1Purchases.settlementVerified,
          payloadNonEmpty: x402L1Purchases.payloadNonEmpty,
          lateSettlement: sql<unknown>`${x402L1Purchases.rawResponseMeta}->'lateSettlement'`,
          circleGateway: sql<unknown>`${x402L1Purchases.rawResponseMeta}->'circleGateway'`,
          l2Detail: sql<unknown>`CASE WHEN jsonb_typeof(${x402L1Purchases.rawResponseMeta}) = 'object' THEN ${x402L1Purchases.rawResponseMeta}->'l2' END`,
          l2BodyHead: sql<string | null>`CASE WHEN ${x402L1Purchases.l2Schema} = 'mismatch' AND jsonb_typeof(${x402L1Purchases.rawResponseMeta}) = 'object' THEN left(${x402L1Purchases.rawResponseMeta}->>'bodyHead', 500) END`,
          l2ContentType: sql<string | null>`CASE WHEN jsonb_typeof(${x402L1Purchases.rawResponseMeta}) = 'object' THEN left(${x402L1Purchases.rawResponseMeta}->>'contentType', 60) END`,
          answerCheck: sql<unknown>`CASE WHEN jsonb_typeof(${x402L1Purchases.rawResponseMeta}) = 'object' THEN ${x402L1Purchases.rawResponseMeta}->'answerCheck' END`,
        })
        .from(x402L1Purchases)
        .where(
          and(
            eq(x402L1Purchases.endpointId, id),
            inArray(x402L1Purchases.status, [...PAID_ATTEMPT_STATUSES]),
            sql`${sql.raw(publicPurchaseVisible("x402_l1_purchases"))}`,
          ),
        )
        .orderBy(desc(x402L1Purchases.attemptedAt))
        .limit(100);
      const revoked = await loadRevokedAtByPurchaseId(
        db,
        raw.map((r) => r.id),
      );
      purchases = attachPurchaseStageFields(
        withSettledTier(
          raw.map(({ id: _id, payloadNonEmpty: _p, ...row }) => row),
          e.declaredSchema,
        ).map((p, i) => ({
          ...p,
          id: raw[i]!.id,
          payloadNonEmpty: raw[i]!.payloadNonEmpty,
          authNonce: raw[i]!.authNonce,
        })),
        revoked,
      );
      totals = await countPaidAttempts(db, id);
    } catch (error) {
      if (!isMissingSchemaError(error)) throw error;
    }

    const {
      attempts: attemptCount,
      settled: settledCount,
      delivered: deliveredCount,
      inconclusive: inconclusiveCount,
      inconclusiveSettled: inconclusiveSettledCount,
      settledResultUnseen: settledResultUnseenCount,
      inconclusiveByReason,
    } = totals;
    // 2026-09-05: 判定できた settled だけを分母にする。保留にした行を分母に残すと、
    // 「売り手の不履行として数えない」と言いながら率では不履行として効いてしまう。
    // 2026-09-17: 分母は settled なので、差し引くのも settled の保留分だけ。
    // 2026-12-08.1: 202・HTTP なし（結果未確認）も分母から外す。売り手の不履行ではない。
    const judged = judgedSettledCount(settledCount, inconclusiveSettledCount + settledResultUnseenCount);
    return {
      endpointId: e.id,
      resourceKey: e.resourceKey,
      resourceUrl: e.resourceUrl,
      network: e.network,
      status: e.status,
      purchases,
      attemptCount,
      settledCount,
      deliveredCount,
      inconclusiveCount,
      inconclusiveSettledCount,
      settledResultUnseenCount,
      inconclusiveByReason,
      settleRatePct:
        pct1(settledCount, attemptCount),
      deliveryRatePct: pct1(deliveredCount, judged),
    };
  } catch (error) {
    if (isMissingSchemaError(error)) return null;
    throw error;
  }
}

/**
 * a から b までの UTC 暦日の差（同じ UTC 日なら 0、a が前日なら 1）。負にはしない。
 * 経過時間を 24 時間で割ると、前日の夕方の測定が翌日の未明に「0 日前」になる（2026-09-29 監査）。
 */
export function utcCalendarDaysBetween(a: Date, b: Date): number {
  const day = (d: Date) => Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 86_400_000);
  return Math.max(0, day(b) - day(a));
}

export type ObservatoryStats = {
  totalEndpoints: number;
  activeEndpoints: number;
  delistedEndpoints: number;
  /** Endpoints whose published word is fail. A delisted fail streak is withdrawnFail, not this. */
  publishedFail: number;
  /** publishedFail のうち、最新の fail を出した probe が 30 日より前の endpoint（定義は publishedFail のまま・窓だけ分ける）。 */
  publishedFailProbeOlderThan30d: number;
  /**
   * Delisted endpoints whose newest probes would publish as fail.
   * Left out of publishedFail. Since 2026-10-24.
   */
  withdrawnFail: number;
  /**
   * 最新の probe が pass の endpoint。**掲載落ち（delisted）を含む**——分母は totalEndpoints。
   * 2026-09-29 敵対的監査 4 周目: トップが「L0 pass 21,229」を掲載中 20,086 より大きい数として
   * 出していた。掲載中だけの数は publishedPassActive。
   */
  publishedPass: number;
  /** publishedPass のうち、いまカタログに掲載中（status = 'active'）の endpoint。 */
  publishedPassActive: number;
  /**
   * publishedPassActive のうち、最新の probe（= pass）が 7 日より前の endpoint。
   * pass は次の probe まで据え置かれるので、古い pass を新しい pass と同じ顔で出さないための内訳。
   */
  publishedPassActiveProbeOlderThan7d: number;
  /** No declared method / no probe yet / gate not met. */
  publishedUnverified: number;
  methodUndeclared: number;
  eventCounts: { delisted: number; relisted: number; settleDrop: number };
  /**
   * L1 paid purchases: attempts include refusals-after-sign only (spent money);
   * settled = transfer confirmed on-chain; delivered = settled AND the paid
   * request returned 2xx（2026-09-04 監査 E・P0-3）.
   */
  l1: {
    attempts: number;
    settled: number;
    delivered: number;
    /**
     * settled のうち有料応答が 4xx だった件数（2026-09-05）。**delivered の判定を
     * 保留にした行**であって、売り手の不履行ではない。我々は POST に `{}` を送り、
     * API キーを持たずに買う——4xx は我々の要求の形で説明がつく。方法論 §2 が
     * `path_template` に対して既に持っていた原則を、URL からボディと認証まで広げた。
     * 行は消さない。規則の正典は delivery.ts。
     */
    inconclusive: number;
    /**
     * inconclusive のうち settled のもの（2026-09-17 Issue #29）。「settled − delivered −
     * inconclusiveSettled」が 2xx でも 4xx でもなく金が動いた件数になる。
     */
    inconclusiveSettled: number;
    /** 理由別の内訳（和は inconclusive）。 */
    inconclusiveByReason: InconclusiveByReason;
    /**
     * settled − delivered − inconclusiveSettled − settledResultUnseen（2026-11-27・2026-12-08.1 で 202 と応答なしを外した）。
     * 決済が成立し、届かず、保留の 4xx でもなく、vet402 が結果を見届けた行（5xx・空の 2xx）。引き算を読み手にさせない。
     */
    settledNotDelivered: number;
    /**
     * 2026-12-08.1: settled のうち 202 Accepted か HTTP の答えが無い行（vet402 が結果を取りに行かない・待ちを打ち切った）。
     * 売り手の不履行に数えない（delivery.ts settledResultUnseenPredicate）。
     */
    settledResultUnseen: number;
    /**
     * 2026-12-08: settledResultUnseen の内訳（和は settledResultUnseen）。accepted202 は 202 で取りに行って届いたと確かめていない行、
     * noAnswer は支払い付きの要求に HTTP の答えが無かった行（async-result-public.ts）。
     */
    settledResultUnseenByAnswer: SettledResultUnseenByAnswer;
    /**
     * 2026-12-08: settled の 202 の全部（settledAccepted202）と、結果を後で取りに行った結果のバケツ（和は settledAccepted202）。
     * delivered は l1.delivered に入った分。not_followed はまだ取りに行っていない行（async-result-public.ts）。
     */
    asyncResultFollow: AsyncResultFollowStats;
    /**
     * settled のうち署名 nonce（EVM: EIP-3009 の authorization nonce / Solana: 我々が
     * 生成した memo）まで束縛できた件数。2026-09-05 監査 S-4 / S-17: settled を
     * 1 段で出していたので、2026-09-04 12:00 UTC より前の「金額・宛先の一致のみ」の
     * 行と区別がつかなかった。件数は動かさず強度だけ分ける（settled-tier.ts）。
     */
    settledNonceBound: number;
    /** settled のうち nonce 束縛の無い件数。nonceBound との和は必ず settled。 */
    settledAmountPayeeOnly: number;
    /**
     * settled のうち、tx を売り手が名指さず vet402 の決済索引が貼った件数（遅延回収・2026-09-20）。
     * nonceBound / amountPayeeOnly とは別の軸（証拠の強さではなく、tx の出所）。規則は settlement-source.ts。
     */
    settledLateLinked: number;
    /** settled のうち Circle Gateway のバッチで決済された行（settlement_source=circle_gateway）。 */
    settledCircleGateway: number;
    /** 決済ブロック時刻が試行の -5 分〜+15 分に入った settled 件数。 */
    settledTimeWindowOk: number;
    /** 決済ブロック時刻を我々が持っていない settled 件数（ok とも outside とも言えない）。 */
    settledTimeWindowUnknown: number;
    endpointsAttempted: number;
    /** settled の行を 1 つ以上持つ endpoint（掲載落ちを含む）。下の 2 つの和。 */
    endpointsSettled: number;
    /**
     * endpointsSettled のうち、売り手が有料応答のレシートで名指した tx（settlement_source = seller_claim）の
     * settled 行を 1 つ以上持つ endpoint（2026-09-29 敵対的監査 4 周目）。
     */
    endpointsSettledSellerReceipt: number;
    /**
     * endpointsSettled のうち、seller_claim の settled 行が 1 本も無い endpoint。
     * 残りは vet402_index か circle_gateway の settled 行だけ（state API の内訳定義と同じ）。
     */
    endpointsSettledIndexOnly: number;
    endpointsDelivered: number;
    /**
     * 照合待ち（status = settle_claimed: 売り手が決済を申告し、vet402 がまだチェーンで読み直していない）の件数
     * （2026-09-29 監査 5 周目）。attempts に入り、delivered にも inconclusive にも入らない。
     * llms.txt は「通常 1 日以内に settled へ」と書いていたが、17 日照合待ちの行があった。長く待つ行の数を並べて出す。
     */
    awaitingReread: number;
    /** そのうち試行から 1 日（24 時間）より古い行。 */
    awaitingRereadOlderThan1d: number;
    /** そのうち試行から 7 日より古い行。 */
    awaitingRereadOlderThan7d: number;
    /** 照合待ちのうち一番古い試行の時刻（ISO8601 UTC・無ければ null）。 */
    awaitingRereadOldestAttemptAt: string | null;
    /**
     * L1 を最後に試した時刻（ISO8601 UTC・全チェーン横断・一度も無ければ null）。
     * 2026-09-05: 実行時キルスイッチが入り、停止中は下の件数がまったく動かない。
     * この 1 つが無いと、読み手は「静かな日」と「止めている日」を区別できず、
     * 古い件数を今日の観測として引く。分母を出す面は鮮度も出す。
     * status は問わない——署名前に終わった試行も「見に行った」事実ではある。
     */
    lastAttemptAt: string | null;
    /**
     * L1 のチェーン別内訳。L0 の byChain と違いテストネットを落とさない——
     * 落とすと和が l1.settled と合わなくなり、分母として使えなくなる。
     */
    byChain: L1ChainStats[];
    /** facilitator 識別子別の L1 集計（規則は l1-facilitator.ts）。識別できない行は facilitator=unknown。 */
    byFacilitator: L1FacilitatorBucket[];
    /**
     * 直近 windowDays の settled 購入のうち、保存済みの答えチェック（raw_response_meta.answerCheck）で
     * checked=true と記録された行の割合。cron がネットワーク無しで verdict を書いた結果を数える。
     */
    answerCheck: L1AnswerCheckStats;
  };
  /**
   * 運営自身（vet402）の endpoint として、上のどの数からも取り除かれた件数。
   * **0 は「除外が効いていない」ではなく「取り除く行が無かった」**——vet402 が
   * 自分の endpoint をカタログに載せていなければ 0 になる。denylist そのものが
   * 空なら operator-sql.ts が鳴らす（この数では区別できない）。
   */
  operatorEndpointsExcluded: number;
  /**
   * 自己除外の名簿が設定されているか。`operatorEndpointsExcluded` の 0 が
   * 「一致が無かった」なのか「名簿が空＝規則が効いていない」なのかを分ける
   * （2026-09-19 最終確認 H3）。**誰を外しているかは出さない。**
   */
  operatorExclusionConfigured: boolean;
  /**
   * 主カタログ（CDP Bazaar）の最新スナップショット。**別カタログの行を混ぜない**——
   * 2026-09-19 まではタイブレークが無く、Tempo の mpp_directory の「取得が不完全」が
   * Bazaar 側の件数の見出しに付いていた。
   */
  latestSnapshot: CatalogSnapshot | null;
  /** source ごとの最新スナップショット（Bazaar・mpp_directory）。取得時点は面で別々に出す。 */
  catalogSnapshots: CatalogSnapshot[];
  /**
   * CDP Bazaar の取り込みの鮮度（2026-10-30 設計 v5・docs/catalog-staleness-contract.md）。最後に閉じた強い周回が
   * 36 時間より前なら true（強い周回が無いときは契約書 4.4 の規則）。max(last_seen_at) では判定しない。値は getCdpBazaarIngestFreshness が決める。
   */
  cdpBazaarIngestStale: boolean;
  /** 最後に閉じた強い周回の completed_at（ISO8601 UTC）。無ければ null。 */
  cdpBazaarLastStrongPassAt: string | null;
  /** B1: purchase lifecycle stage counts (all x402_l1_purchases rows). */
  lifecycle: PurchaseLifecycleCounts;
  /**
   * 掲載総数の内訳（2026-12-18）。各フィールドは上の同名将と同じ定義（totalOnRecord = totalEndpoints など）。
   */
  catalogUsability: CatalogUsability;
  /** catalogUsability.onTemporaryHost の元（SQL 集計）。 */
  onTemporaryHost: number;
};

/** 1 カタログ source の最新取得。fetchedCount < totalCount はその source だけの不完全さ。 */
export type CatalogSnapshot = {
  source: string;
  snapshotDate: string;
  totalCount: number;
  fetchedCount: number;
  /**
   * snapshot の complete 列（2026-10-30 設計 v5）。Bazaar はカーソルの周回の強弱（true = 強い周回、false = 弱い周回）。
   * NULL は列ができる前の行。Bazaar の fetchedCount はその周回で見えた行の数（重複を畳んだ後）で、総数を下回りうる。
   */
  complete?: boolean | null;
  /**
   * Bazaar だけ: カーソルが周回を 1 つでも閉じたか。false のあいだ（導入直後）、最新の cdp の snapshot は旧の同期が書いた行で、
   * complete は周回の強弱ではない。Bazaar 以外は undefined。
   */
  cursorPassCompleted?: boolean;
  status?: "complete" | "partial" | "fetch_failed";
  snapshotOnly?: boolean;
};

/** 1 チェーン分の L1 実測。settledNonceBound + settledAmountPayeeOnly = settled。 */
export type L1ChainStats = {
  /** Join key from chainLabel(). Unchanged (BSC, stellar:pubnet, Arbitrum, …). */
  chain: string;
  /** Public name from publicChainLabel(). Screens show this. */
  label: string;
  /** Canonical CAIP-2 for this chain. */
  network: string;
  attempts: number;
  settled: number;
  delivered: number;
  /** 判定保留の署名済み試行（delivery.ts の heldReasonOf・settled とは限らない）。delivered とは足し合わせない。 */
  inconclusive: number;
  /** inconclusive のうち settled（settled_4xx）。このチェーンの deliveryRatePct の分母は settled − これ − settledResultUnseen。 */
  inconclusiveSettled: number;
  /**
   * 2026-12-08.1: settled のうち 202 Accepted か HTTP なし（vet402 が結果を見届けていない・settledResultUnseenPredicate）。
   * 届いた率の分母から外す。和は l1.settledResultUnseen。古いキャッシュには無い（0 とみなす）。
   */
  settledResultUnseen?: number;
  settledNonceBound: number;
  settledAmountPayeeOnly: number;
};

/**
 * 公開の鮮度の欄（cdpBazaarIngestStale）の判定（2026-10-30 設計 v5 の 4）。x402_catalog_cursors の
 * last_strong_pass_completed_at で決める（catalog-freshness.ts。見張りと同じ規則）。getObservatoryStats は
 * この関数の結果をそのまま載せる。表がまだ無い環境では古くない扱い（カーソルが動いていない）。
 */
export async function getCdpBazaarIngestFreshness(
  options: { now?: Date } = {},
): Promise<{ lastStrongPassAt: string | null; stale: boolean; passCompleted: boolean }> {
  const db = getDb();
  if (!db) return { lastStrongPassAt: null, stale: false, passCompleted: false };
  try {
    const f = await readCdpPassFreshness(db, options.now ?? new Date());
    return {
      lastStrongPassAt: f.lastStrongPassCompletedAt ? toIsoUtc(f.lastStrongPassCompletedAt) : null,
      stale: f.stale,
      passCompleted: f.lastPassCompletedAt !== null,
    };
  } catch (error) {
    if (isMissingSchemaError(error)) return { lastStrongPassAt: null, stale: false, passCompleted: false };
    throw error;
  }
}

export async function getObservatoryStats(): Promise<ObservatoryStats> {
  const empty: ObservatoryStats = {
    totalEndpoints: 0,
    activeEndpoints: 0,
    delistedEndpoints: 0,
    publishedFail: 0,
    publishedFailProbeOlderThan30d: 0,
    withdrawnFail: 0,
    publishedPass: 0,
    publishedPassActive: 0,
    publishedPassActiveProbeOlderThan7d: 0,
    publishedUnverified: 0,
    methodUndeclared: 0,
    eventCounts: { delisted: 0, relisted: 0, settleDrop: 0 },
    l1: {
      attempts: 0,
      settled: 0,
      delivered: 0,
      inconclusive: 0,
      inconclusiveSettled: 0,
      settledNotDelivered: 0,
      settledResultUnseen: 0,
      settledResultUnseenByAnswer: emptySettledResultUnseenByAnswer(),
      asyncResultFollow: emptyAsyncResultFollowStats(),
      inconclusiveByReason: { settled4xx: 0, unsettled4xx: 0, payerUnfunded: 0 },
      settledNonceBound: 0,
      settledAmountPayeeOnly: 0,
      settledLateLinked: 0,
      settledCircleGateway: 0,
      settledTimeWindowOk: 0,
      settledTimeWindowUnknown: 0,
      endpointsAttempted: 0,
      endpointsSettled: 0,
      endpointsSettledSellerReceipt: 0,
      endpointsSettledIndexOnly: 0,
      endpointsDelivered: 0,
      awaitingReread: 0,
      awaitingRereadOlderThan1d: 0,
      awaitingRereadOlderThan7d: 0,
      awaitingRereadOldestAttemptAt: null,
      lastAttemptAt: null,
      byChain: [],
      byFacilitator: withUnknownFacilitatorBucket([]),
      answerCheck: emptyL1AnswerCheckStats(),
    },
    operatorEndpointsExcluded: 0,
    operatorExclusionConfigured: isOperatorExclusionConfigured(),
    latestSnapshot: null,
    catalogSnapshots: [],
    cdpBazaarIngestStale: false,
    cdpBazaarLastStrongPassAt: null,
    lifecycle: emptyPurchaseLifecycle(),
    onTemporaryHost: 0,
    catalogUsability: catalogUsabilityOf(
      {
        totalEndpoints: 0,
        onTemporaryHost: 0,
        publishedPassActive: 0,
        l1: { endpointsDelivered: 0 },
      },
      new Date(0).toISOString(),
    ),
  };
  const db = getDb();
  if (!db) return empty;

  // vet402's own endpoint(s) never pad the aggregate — a measurer is not a
  // neutral third party in its own numbers. Empty denylist → no-op.
  const operatorExclusion = sql`WHERE ${operatorExclusionPredicate("e")} AND ${notSellerRetestRequestSourceSql()}`;

  try {
    const readAt = new Date().toISOString();
    // Publication-gated verdict per endpoint, computed in SQL with the same
    // rule as publishedVerdict(): latest pass → pass; latest fail counts its
    // streak against the gate; everything else → unverified.
    const raw = await db.execute(sql`
      WITH latest AS (
        SELECT e.id, e.status, e.method, e.resource_key,
               lp.verdicts AS verdicts, lp.last_probed_at
        FROM x402_endpoints e
        LEFT JOIN LATERAL (
          SELECT array_agg(v.verdict ORDER BY v.probed_at DESC, v.id DESC) AS verdicts, max(v.probed_at) AS last_probed_at
          FROM (
            SELECT verdict, probed_at, id FROM x402_l0_probes p
            WHERE p.endpoint_id = e.id
            ORDER BY probed_at DESC, id DESC
            LIMIT ${MIN_CONSECUTIVE_FAILS_TO_PUBLISH}
          ) v
        ) lp ON true
        ${operatorExclusion}
      )
      SELECT
        count(*)::int AS total,
        count(*) FILTER (WHERE status = 'active')::int AS active,
        count(*) FILTER (WHERE status = 'delisted')::int AS delisted,
        count(*) FILTER (WHERE method IS NULL)::int AS method_undeclared,
        count(*) FILTER (WHERE verdicts[1] = 'pass')::int AS published_pass,
        count(*) FILTER (WHERE verdicts[1] = 'pass' AND status = 'active')::int AS published_pass_active,
        count(*) FILTER (
          WHERE verdicts[1] = 'pass' AND status = 'active'
            AND last_probed_at <= now() - interval '7 days'
        )::int AS published_pass_active_stale,
        count(*) FILTER (
          WHERE verdicts[1] = 'fail'
            AND cardinality(verdicts) >= ${MIN_CONSECUTIVE_FAILS_TO_PUBLISH}
            AND NOT EXISTS (
              SELECT 1 FROM unnest(verdicts) AS u(v) WHERE u.v <> 'fail'
            )
            AND status <> 'delisted'
        )::int AS published_fail,
        count(*) FILTER (
          WHERE verdicts[1] = 'fail'
            AND cardinality(verdicts) >= ${MIN_CONSECUTIVE_FAILS_TO_PUBLISH}
            AND NOT EXISTS (
              SELECT 1 FROM unnest(verdicts) AS u(v) WHERE u.v <> 'fail'
            )
            AND status <> 'delisted'
            AND last_probed_at <= now() - interval '30 days'
        )::int AS published_fail_probe_older_than_30d,
        count(*) FILTER (
          WHERE verdicts[1] = 'fail'
            AND cardinality(verdicts) >= ${MIN_CONSECUTIVE_FAILS_TO_PUBLISH}
            AND NOT EXISTS (
              SELECT 1 FROM unnest(verdicts) AS u(v) WHERE u.v <> 'fail'
            )
            AND status = 'delisted'
        )::int AS withdrawn_fail
      FROM latest
    `);
    const list = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as Record<
      string,
      unknown
    >[];
    const agg = list[0] ?? {};
    const total = Number(agg.total ?? 0);
    const publishedPass = Number(agg.published_pass ?? 0);
    const publishedFail = Number(agg.published_fail ?? 0);
    const publishedFailProbeOlderThan30d = Number(agg.published_fail_probe_older_than_30d ?? 0);
    const withdrawnFail = Number(agg.withdrawn_fail ?? 0);
    const onTemporaryHost = await countEndpointsOnTemporaryHost(db, operatorExclusion);

    // 2026-09-19 再レビュー V2: 除外が**今日何件取り除いているか**を数えて出す。
    // 「自社を外している」とだけ書くと、env が外れて 0 件になった日にも同じ文が
    // 「効いている保証」として読まれる。件数なら、0 は 0 と読める。
    const exRaw = await db.execute(sql`
      SELECT count(*)::int AS n FROM x402_endpoints e WHERE ${operatorMatchPredicate("e")}
    `);
    const exList = (Array.isArray(exRaw) ? exRaw : (exRaw as { rows?: unknown[] }).rows ?? []) as {
      n: number;
    }[];
    const operatorEndpointsExcluded = Number(exList[0]?.n ?? 0);

    const evRaw = await db.execute(sql`
      SELECT event_type, count(*)::int AS n
      FROM x402_delisting_events GROUP BY event_type
    `);
    const evList = (Array.isArray(evRaw) ? evRaw : (evRaw as { rows?: unknown[] }).rows ?? []) as {
      event_type: string;
      n: number;
    }[];
    const ev = Object.fromEntries(evList.map((r) => [r.event_type, Number(r.n)]));

    let l1 = {
      attempts: 0,
      settled: 0,
      delivered: 0,
      inconclusive: 0,
      inconclusiveSettled: 0,
      settledNotDelivered: 0,
      settledResultUnseen: 0,
      settledResultUnseenByAnswer: emptySettledResultUnseenByAnswer(),
      asyncResultFollow: emptyAsyncResultFollowStats(),
      inconclusiveByReason: { settled4xx: 0, unsettled4xx: 0, payerUnfunded: 0 } as InconclusiveByReason,
      settledNonceBound: 0,
      settledAmountPayeeOnly: 0,
      settledLateLinked: 0,
      settledCircleGateway: 0,
      settledTimeWindowOk: 0,
      settledTimeWindowUnknown: 0,
      endpointsAttempted: 0,
      endpointsSettled: 0,
      endpointsSettledSellerReceipt: 0,
      endpointsSettledIndexOnly: 0,
      endpointsDelivered: 0,
      awaitingReread: 0,
      awaitingRereadOlderThan1d: 0,
      awaitingRereadOlderThan7d: 0,
      awaitingRereadOldestAttemptAt: null as string | null,
      lastAttemptAt: null as string | null,
      byChain: [] as L1ChainStats[],
      byFacilitator: withUnknownFacilitatorBucket([]),
      answerCheck: emptyL1AnswerCheckStats(),
    };
    try {
      const l1Raw = await db.execute(sql`
        -- 2026-09-05: 支払い後 4xx は判定保留。delivered の分母から外す（delivery.ts）。
        -- 2026-09-17 Issue #29: 決済レシートなしの 4xx と資金切れ期間の 402・5xx も保留。
        -- 2026-11-30 A-L8: 先頭の5つの数は /reliability と同じ1つの断片（l1-public-aggregate.ts）。
        SELECT ${sql.raw(l1PublicAggregateMetricsSelectPlain())},
               count(*) FILTER (WHERE (${sql.raw(heldReasonSql())}) = 'unsettled_4xx')::int AS inconclusive_unsettled_4xx,
               count(*) FILTER (WHERE (${sql.raw(heldReasonSql())}) = 'payer_unfunded')::int AS inconclusive_payer_unfunded,
               -- 2026-12-08: 見届けていない行の内訳と、202 の結果を後で取りに行った結果（async-result-public.ts）。
               ${sql.raw(asyncResultPublicSelectPlain())},
               -- 2026-09-05 監査 S-4 / S-17: settled の証拠強度は 1 段ではない。
               -- 定義は settled-tier.ts が単独で持つ（JS の分類と同じ規則）。
               count(*) FILTER (WHERE ${sql.raw(settledTierPredicate("nonce_bound"))})::int AS settled_nonce_bound,
               count(*) FILTER (WHERE ${sql.raw(settledTierPredicate("amount_payee_only"))})::int AS settled_amount_payee_only,
               -- 2026-09-20: tx を売り手ではなく vet402 の索引が貼った settled（settlement-source.ts）。
               count(*) FILTER (WHERE ${sql.raw(settledLateLinkedPredicate())})::int AS settled_late_linked,
               count(*) FILTER (WHERE status = 'settled' AND (${sql.raw(settlementSourceSql())}) = 'circle_gateway')::int AS settled_circle_gateway,
               count(DISTINCT endpoint_id)::int AS endpoints,
               count(DISTINCT endpoint_id) FILTER (WHERE status = 'settled')::int AS endpoints_settled,
               -- 2026-09-29 敵対的監査 4 周目: 「settled with receipt」の endpoint 数を、売り手のレシートで
               -- 名指された tx を 1 本でも持つものと、vet402 の索引が貼った tx しか無いものに分ける。
               count(DISTINCT endpoint_id) FILTER (
                 WHERE status = 'settled' AND (${sql.raw(settlementSourceSql())}) = 'seller_claim'
               )::int AS endpoints_settled_seller_receipt,
               count(DISTINCT endpoint_id) FILTER (WHERE ${sql.raw(deliveredPredicate())})::int AS endpoints_delivered,
               -- 2026-09-29 監査 5 周目: 照合待ち（settle_claimed）の件数と、長く待っている行の数。
               count(*) FILTER (WHERE status = 'settle_claimed')::int AS awaiting_reread,
               count(*) FILTER (WHERE status = 'settle_claimed' AND attempted_at < now() - interval '1 day')::int AS awaiting_reread_1d,
               count(*) FILTER (WHERE status = 'settle_claimed' AND attempted_at < now() - interval '7 days')::int AS awaiting_reread_7d,
               to_char(min(attempted_at) FILTER (WHERE status = 'settle_claimed' AND ${sql.raw(publicPurchaseVisible("x402_l1_purchases"))}) AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS awaiting_reread_oldest
        FROM x402_l1_purchases
        WHERE ${sql.raw(publicPurchaseVisible("x402_l1_purchases"))}
          AND ${sql.raw(notDeliveryLedgerPurchaseSql())}
          AND status IN (${sql.raw(l1PublicAggregateStatusInClause())})
      `);
      const l1List = (Array.isArray(l1Raw) ? l1Raw : (l1Raw as { rows?: unknown[] }).rows ?? []) as {
        attempts: number;
        settled: number;
        delivered: number;
        inconclusive: number;
        inconclusive_settled: number;
        settled_result_unseen: number;
        inconclusive_unsettled_4xx: number;
        inconclusive_payer_unfunded: number;
        settled_nonce_bound: number;
        settled_amount_payee_only: number;
        settled_late_linked: number;
        settled_circle_gateway: number;
        endpoints: number;
        endpoints_settled: number;
        endpoints_settled_seller_receipt: number;
        endpoints_delivered: number;
        awaiting_reread: number;
        awaiting_reread_1d: number;
        awaiting_reread_7d: number;
        awaiting_reread_oldest: string | null;
      }[];
      if (l1List[0]) {
        l1 = {
          ...l1,
          attempts: Number(l1List[0].attempts),
          settled: Number(l1List[0].settled),
          delivered: Number(l1List[0].delivered ?? 0),
          inconclusive: Number(l1List[0].inconclusive ?? 0),
          inconclusiveSettled: Number(l1List[0].inconclusive_settled ?? 0),
          settledNotDelivered: Math.max(
            0,
            Number(l1List[0].settled) -
              Number(l1List[0].delivered ?? 0) -
              Number(l1List[0].inconclusive_settled ?? 0) -
              Number(l1List[0].settled_result_unseen ?? 0),
          ),
          settledResultUnseen: Number(l1List[0].settled_result_unseen ?? 0),
          ...asyncResultPublicFromRow(l1List[0] as unknown as Record<string, unknown>),
          inconclusiveByReason: {
            settled4xx: Number(l1List[0].inconclusive_settled ?? 0),
            unsettled4xx: Number(l1List[0].inconclusive_unsettled_4xx ?? 0),
            payerUnfunded: Number(l1List[0].inconclusive_payer_unfunded ?? 0),
          },
          settledNonceBound: Number(l1List[0].settled_nonce_bound ?? 0),
          settledAmountPayeeOnly: Number(l1List[0].settled_amount_payee_only ?? 0),
          settledLateLinked: Number(l1List[0].settled_late_linked ?? 0),
          settledCircleGateway: Number(l1List[0].settled_circle_gateway ?? 0),
          endpointsAttempted: Number(l1List[0].endpoints),
          endpointsSettled: Number(l1List[0].endpoints_settled ?? 0),
          endpointsSettledSellerReceipt: Number(l1List[0].endpoints_settled_seller_receipt ?? 0),
          endpointsSettledIndexOnly: Math.max(
            0,
            Number(l1List[0].endpoints_settled ?? 0) - Number(l1List[0].endpoints_settled_seller_receipt ?? 0),
          ),
          endpointsDelivered: Number(l1List[0].endpoints_delivered ?? 0),
          awaitingReread: Number(l1List[0].awaiting_reread ?? 0),
          awaitingRereadOlderThan1d: Number(l1List[0].awaiting_reread_1d ?? 0),
          awaitingRereadOlderThan7d: Number(l1List[0].awaiting_reread_7d ?? 0),
          awaitingRereadOldestAttemptAt: l1List[0].awaiting_reread_oldest ? String(l1List[0].awaiting_reread_oldest) : null,
        };
      }

      // チェーン別。network の別名（"base" と "eip155:8453" は同じチェーン）は
      // SQL の GROUP BY では畳めないので、L0 側と同じく chainLabel() で JS 側で束ねる。
      // テストネットは落とさない——落とすと和が l1.settled と合わず、分母に使えない。
      const chainRaw = await db.execute(sql`
        SELECT network,
               count(*)::int AS attempts,
               count(*) FILTER (WHERE status = 'settled')::int AS settled,
               count(*) FILTER (WHERE ${sql.raw(deliveredPredicate())})::int AS delivered,
               count(*) FILTER (WHERE ${sql.raw(inconclusivePredicate())})::int AS inconclusive,
               count(*) FILTER (WHERE ${sql.raw(inconclusiveSettledPredicate())})::int AS inconclusive_settled,
               count(*) FILTER (WHERE ${sql.raw(settledResultUnseenPredicate())})::int AS settled_result_unseen,
               count(*) FILTER (WHERE ${sql.raw(settledTierPredicate("nonce_bound"))})::int AS settled_nonce_bound,
               count(*) FILTER (WHERE ${sql.raw(settledTierPredicate("amount_payee_only"))})::int AS settled_amount_payee_only
        FROM x402_l1_purchases
        WHERE ${sql.raw(publicPurchaseVisible("x402_l1_purchases"))}
          AND ${sql.raw(notDeliveryLedgerPurchaseSql())}
          AND status IN (${sql.raw(l1PublicAggregateStatusInClause())})
        GROUP BY network
      `);
      const chainRows = (
        Array.isArray(chainRaw) ? chainRaw : (chainRaw as { rows?: unknown[] }).rows ?? []
      ) as {
        network: string | null;
        attempts: number;
        settled: number;
        delivered: number;
        inconclusive: number;
        inconclusive_settled: number;
        settled_result_unseen: number;
        settled_nonce_bound: number;
        settled_amount_payee_only: number;
      }[];
      const folded = new Map<string, L1ChainStats>();
      for (const row of chainRows) {
        // v1 スラグ（"base" / "solana" / "xrpl" …）は先に CAIP-2 へ寄せてからラベルを引く
        // （explorerTxUrl と同じ流儀）。同じラベルに畳まれた行は下で合算される。
        const chain = chainLabel(toCaip2(row.network));
        const id = chainIdentity(chain);
        const entry = folded.get(chain) ?? {
          chain: id.chain,
          label: id.label,
          network: id.network,
          attempts: 0,
          settled: 0,
          delivered: 0,
          inconclusive: 0,
          inconclusiveSettled: 0,
          settledResultUnseen: 0,
          settledNonceBound: 0,
          settledAmountPayeeOnly: 0,
        };
        entry.attempts += Number(row.attempts ?? 0);
        entry.settled += Number(row.settled ?? 0);
        entry.delivered += Number(row.delivered ?? 0);
        entry.inconclusive += Number(row.inconclusive ?? 0);
        entry.inconclusiveSettled += Number(row.inconclusive_settled ?? 0);
        entry.settledResultUnseen = (entry.settledResultUnseen ?? 0) + Number(row.settled_result_unseen ?? 0);
        entry.settledNonceBound += Number(row.settled_nonce_bound ?? 0);
        entry.settledAmountPayeeOnly += Number(row.settled_amount_payee_only ?? 0);
        folded.set(chain, entry);
      }
      l1.byChain = [...folded.values()].sort((a, b) => b.attempts - a.attempts || a.chain.localeCompare(b.chain));

      const facRaw = await db.execute(sql`
        SELECT ${sql.raw(l1FacilitatorIdSql("pu"))} AS facilitator,
               count(*)::int AS attempts,
               count(*) FILTER (WHERE pu.status = 'settled')::int AS settled,
               count(*) FILTER (WHERE ${sql.raw(deliveredPredicate("pu"))})::int AS delivered,
               count(*) FILTER (WHERE ${sql.raw(inconclusiveSettledPredicate("pu"))})::int AS inconclusive_settled
        FROM x402_l1_purchases pu
        WHERE ${sql.raw(publicPurchaseVisible("pu"))}
          AND ${sql.raw(notDeliveryLedgerPurchaseSql("pu"))}
          AND pu.status IN (${sql.raw(l1PublicAggregateStatusInClause())})
        GROUP BY 1
        ORDER BY attempts DESC, facilitator ASC
      `);
      const facRows = (Array.isArray(facRaw) ? facRaw : (facRaw as { rows?: unknown[] }).rows ?? []) as {
        facilitator: string;
        attempts: number;
        settled: number;
        delivered: number;
        inconclusive_settled: number;
      }[];
      l1.byFacilitator = withUnknownFacilitatorBucket(
        facRows.map((r) => ({
          facilitator: String(r.facilitator),
          attempts: Number(r.attempts ?? 0),
          settled: Number(r.settled ?? 0),
          delivered: Number(r.delivered ?? 0),
          inconclusiveSettled: Number(r.inconclusive_settled ?? 0),
        })),
      );

      // 鮮度。上の集計と違って status で絞らない——署名前に終わった試行
      // （no_eligible_accept / over_cap / halted …）も「最後に見に行った時刻」ではある。
      // 件数の分母と鮮度の分母を混ぜないため、別の 1 文で取る。
      const lastRaw = await db.execute(sql`
        SELECT max(attempted_at)::text AS last_attempt_at FROM x402_l1_purchases
        WHERE ${sql.raw(publicPurchaseVisible("x402_l1_purchases"))}
          AND ${sql.raw(notDeliveryLedgerPurchaseSql())}
      `);
      const lastRows = (
        Array.isArray(lastRaw) ? lastRaw : (lastRaw as { rows?: unknown[] }).rows ?? []
      ) as { last_attempt_at: string | null }[];
      l1.lastAttemptAt = toIsoUtc(lastRows[0]?.last_attempt_at ?? null);
    } catch (error) {
      if (!isMissingSchemaError(error)) throw error;
    }

    try {
      l1.answerCheck = await readL1AnswerCheckStats();
    } catch (error) {
      if (!isMissingSchemaError(error)) throw error;
    }

    let lifecycle = emptyPurchaseLifecycle();
    try {
      lifecycle = await getPurchaseLifecycleCounts(db);
    } catch (error) {
      if (!isMissingSchemaError(error)) throw error;
    }

    // 時刻窓は observed_purchases に依存するので別の try で囲む——その表が無い環境で
    // L1 の集計まで 0 に落ちるのは、測れないことと測って 0 だったことの混同になる。
    // lower() 突合は EVM の hex が大小どちらでも同じ tx を指すため（Solana の base58 も
    // 同じ変換を両辺へ当てるので、実在の 2 本が大小差だけで衝突しない限り一致は変わらない）。
    try {
      const winRaw = await db.execute(sql`
        SELECT count(*) FILTER (WHERE ${sql.raw(settlementTimeWindowPredicate("p", "o"))})::int AS in_window,
               count(*) FILTER (WHERE o.block_timestamp IS NULL)::int AS unknown_ts
        FROM x402_l1_purchases p
        LEFT JOIN observed_purchases o ON lower(o.tx_hash) = lower(p.tx_hash)
        WHERE ${sql.raw(publicPurchaseVisible("p"))}
          AND ${sql.raw(notDeliveryLedgerPurchaseSql("p"))}
          AND p.status = 'settled'
      `);
      const winRows = (Array.isArray(winRaw) ? winRaw : (winRaw as { rows?: unknown[] }).rows ?? []) as {
        in_window: number;
        unknown_ts: number;
      }[];
      if (winRows[0]) {
        l1.settledTimeWindowOk = Number(winRows[0].in_window ?? 0);
        l1.settledTimeWindowUnknown = Number(winRows[0].unknown_ts ?? 0);
      }
    } catch (error) {
      if (!isMissingSchemaError(error)) throw error;
    }

    // 2026-09-19: カタログは 1 本ではない（Bazaar と Tempo の mpp_directory）。日付だけで
    // 並べて LIMIT 1 すると、どちらの行が返るかがタイブレーク無しで決まらず、実際には
    // mpp_directory（1,065/1,071）の「取得が不完全」が 29,337 件の表の見出しに付いていた。
    // 主カタログを名指しで取り、他の source は catalogSnapshots に別立てで出す。
    // 2026-09-19 レビュー N2: source ごとに 1 行だけ読む（DISTINCT ON）。日付順に全行
    // 読むと、日数 × source で伸び続ける表を毎リクエスト舐めることになる。
    const snapRaw = await db.execute(sql`
      SELECT DISTINCT ON (source)
             source, snapshot_date, total_count, fetched_count, complete
      FROM x402_catalog_snapshots
      ORDER BY source, snapshot_date DESC, fetched_count DESC, total_count DESC, id DESC
    `);
    const snapRows = (Array.isArray(snapRaw) ? snapRaw : (snapRaw as { rows?: unknown[] }).rows ?? []) as {
      source: string;
      snapshot_date: string;
      total_count: number;
      fetched_count: number;
      complete: boolean | null;
    }[];
    const latestBySource = new Map<string, CatalogSnapshot>();
    for (const r of snapRows) {
      latestBySource.set(r.source, {
        source: String(r.source),
        snapshotDate: String(r.snapshot_date),
        totalCount: Number(r.total_count ?? 0),
        fetchedCount: Number(r.fetched_count ?? 0),
        complete: r.complete === null || r.complete === undefined ? null : Boolean(r.complete),
      });
    }
    const snap = latestBySource.get(CATALOG_SOURCE) ?? null;
    // 公開の鮮度の欄（設計 v5 の 4）。max(last_seen_at) ではなく、最後に閉じた強い周回で決める。
    const freshness = await getCdpBazaarIngestFreshness();
    const cdpSnap = latestBySource.get(CATALOG_SOURCE);
    if (cdpSnap) cdpSnap.cursorPassCompleted = freshness.passCompleted;

    l1.byFacilitator = withUnknownFacilitatorBucket(l1.byFacilitator);

    return {
      l1,
      lifecycle,
      totalEndpoints: total,
      activeEndpoints: Number(agg.active ?? 0),
      delistedEndpoints: Number(agg.delisted ?? 0),
      publishedFail,
      publishedFailProbeOlderThan30d,
      withdrawnFail,
      publishedPass,
      publishedPassActive: Number(agg.published_pass_active ?? 0),
      publishedPassActiveProbeOlderThan7d: Number(agg.published_pass_active_stale ?? 0),
      publishedUnverified: Math.max(0, total - publishedPass - publishedFail - withdrawnFail),
      methodUndeclared: Number(agg.method_undeclared ?? 0),
      eventCounts: {
        delisted: ev.delisted ?? 0,
        relisted: ev.relisted ?? 0,
        settleDrop: ev.settle_drop ?? 0,
      },
      operatorEndpointsExcluded,
      operatorExclusionConfigured: isOperatorExclusionConfigured(),
      latestSnapshot: snap,
      catalogSnapshots: [...latestBySource.values()].map(enrichCatalogSnapshot).sort((a, b) => a.source.localeCompare(b.source)),
      cdpBazaarIngestStale: freshness.stale,
      cdpBazaarLastStrongPassAt: freshness.lastStrongPassAt,
      onTemporaryHost,
      catalogUsability: catalogUsabilityOf(
        {
          totalEndpoints: total,
          onTemporaryHost,
          publishedPassActive: Number(agg.published_pass_active ?? 0),
          l1,
        },
        readAt,
      ),
    };
  } catch (error) {
    if (isMissingSchemaError(error)) return empty;
    throw error;
  }
}

export type ChainStats = {
  /** Join key from chainLabel(). Unchanged. */
  chain: string;
  /** Public name from publicChainLabel(). Screens show this. */
  label: string;
  /** Canonical CAIP-2 for this chain. */
  network: string;
  totalEndpoints: number;
  activeEndpoints: number;
  publishedPass: number;
  publishedFail: number;
  /** Delisted fail streaks. Left out of publishedFail. */
  withdrawnFail: number;
  publishedUnverified: number;
};

/**
 * Per-chain L0 breakdown (design: chain-foundation grant outreach,
 * 2026-08-14). L0 has always been chain-agnostic and $0 — this surfaces the
 * first-mover claim ("we already measure x402 on your chain") per chain
 * instead of only as one aggregate. Grouping happens in JS via chainLabel()
 * because the raw catalog `network` field carries split aliases for the same
 * chain (verified live: "eip155:8453" and "base" both mean Base) that SQL
 * GROUP BY cannot collapse without duplicating the normalization logic.
 */
export async function getObservatoryStatsByChain(
  options: { includeTestnets?: boolean } = {},
): Promise<ChainStats[]> {
  const db = getDb();
  if (!db) return [];

  // 2026-09-19 独立レビュー W1: §1 の総数だけが運営自身の endpoint を外していて、
  // このチェーン別集計は外していなかった（同じ頁の 2 表が別の母集団を数えていた）。
  // 述語は operator-sql.ts の 1 本を通す——写経を増やすと同じ写し忘れがまた起きる。
  const operatorExclusion = sql`WHERE ${operatorExclusionPredicate("e")} AND ${notSellerRetestRequestSourceSql()}`;

  try {
    const raw = await db.execute(sql`
      WITH latest AS (
        SELECT e.id, e.status, e.network,
               lp.verdicts AS verdicts
        FROM x402_endpoints e
        LEFT JOIN LATERAL (
          SELECT array_agg(v.verdict) AS verdicts
          FROM (
            SELECT verdict FROM x402_l0_probes p
            WHERE p.endpoint_id = e.id
            ORDER BY probed_at DESC, id DESC
            LIMIT ${MIN_CONSECUTIVE_FAILS_TO_PUBLISH}
          ) v
        ) lp ON true
        ${operatorExclusion}
      )
      SELECT network, status, verdicts FROM latest
    `);
    const rows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as {
      network: string | null;
      status: string;
      verdicts: string[] | null;
    }[];

    const byChain = new Map<string, ChainStats>();
    for (const row of rows) {
      // L1 の畳み込み（上の l1.byChain）と同じく、v1 スラグを先に CAIP-2 へ寄せてからラベルを引く。
      // 片方だけ寄せると、同じチェーンが L0 と L1 で別のラベルになる。行は endpoint 単位で、
      // 同じラベルに落ちた行は下の ++ で 1 つの entry に合算される。
      const network = toCaip2(row.network);
      // 2026-09-29 監査 5 周目: 「テストネットでない」ではなく「mainnet と分かっている」だけを数える
      // （eip155:11142220 = Celo Sepolia が名前を持たないまま mainnet の表に入っていた）。落とした id は
      // getChainScope の unclassified に出る。
      if (!options.includeTestnets && !isMainnet(network)) continue;
      const chain = chainLabel(network);
      const id = chainIdentity(chain);
      const entry = byChain.get(chain) ?? {
        chain: id.chain,
        label: id.label,
        network: id.network,
        totalEndpoints: 0,
        activeEndpoints: 0,
        publishedPass: 0,
        publishedFail: 0,
        withdrawnFail: 0,
        publishedUnverified: 0,
      };
      entry.totalEndpoints++;
      if (row.status === "active") entry.activeEndpoints++;
      const verdict = publicProbeWord(row.status, row.verdicts ?? []);
      if (verdict === "pass") entry.publishedPass++;
      else if (verdict === "fail") entry.publishedFail++;
      else if (verdict === "withdrawn") entry.withdrawnFail++;
      else entry.publishedUnverified++;
      byChain.set(chain, entry);
    }

    return [...byChain.values()].sort(
      (a, b) => b.totalEndpoints - a.totalEndpoints || a.chain.localeCompare(b.chain),
    );
  } catch (error) {
    if (isMissingSchemaError(error)) return [];
    throw error;
  }
}

/**
 * L0 のチェーン別表（mainnet だけ）の外に出た endpoint の内訳（2026-09-29 監査 5 周目）。
 * sum(byChain.totalEndpoints) + testnetEndpoints + unclassified の和 = totalEndpoints（運営自身の endpoint を除いた数）。
 */
export type ChainScope = {
  testnetEndpoints: number;
  /** mainnet ともテストネットとも名前で分からない network id（そのままの表記）と件数。 */
  unclassified: { network: string; totalEndpoints: number }[];
};

export async function getChainScope(): Promise<ChainScope> {
  const db = getDb();
  if (!db) return { testnetEndpoints: 0, unclassified: [] };
  try {
    // 売り手依頼の行（2026-10-30）はチェーン別の件数にも数えない（§1 の総数と同じ母集団）。
    const chainScopeSellerExclusion = notSellerRetestRequestSourceSql();
    const raw = await db.execute(sql`
      SELECT e.network, count(*)::int AS n FROM x402_endpoints e
      WHERE ${operatorExclusionPredicate("e")} AND ${chainScopeSellerExclusion}
      GROUP BY e.network
    `);
    const rows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as { network: string | null; n: number }[];
    let testnetEndpoints = 0;
    const unclassified = new Map<string, number>();
    for (const r of rows) {
      const network = toCaip2(r.network);
      if (isMainnet(network)) continue;
      if (isTestnet(network)) {
        testnetEndpoints += Number(r.n);
        continue;
      }
      const key = network ?? "unknown";
      unclassified.set(key, (unclassified.get(key) ?? 0) + Number(r.n));
    }
    return {
      testnetEndpoints,
      unclassified: [...unclassified.entries()]
        .map(([network, totalEndpoints]) => ({ network, totalEndpoints }))
        .sort((a, b) => b.totalEndpoints - a.totalEndpoints || a.network.localeCompare(b.network)),
    };
  } catch (error) {
    if (isMissingSchemaError(error)) return { testnetEndpoints: 0, unclassified: [] };
    throw error;
  }
}

export type CoverageShare = {
  activeEndpoints: number;
  measuredLast7d: number;
  /** measured/active を小数1桁%。active=0 は null（0/0は率ではない）。 */
  pct: number | null;
};

/**
 * カバレッジ支配率（GTM §4.4）: 「アクティブ掲載中のエンドポイントのうち、
 * 直近7日以内に vet402 の L0 測定が存在する割合」。分母はカタログの active、
 * 分子は7日窓の実測定——"under regular verification" の機械的定義。
 * 主張はこの分母付きの形でのみ公開する（"largest share" の裏付けは
 * この数字と、他に同種の公開系列が無いという観測で語る）。
 */
export async function getCoverageShare(): Promise<CoverageShare> {
  const db = getDb();
  if (!db) return { activeEndpoints: 0, measuredLast7d: 0, pct: null };
  try {
    const raw = await db.execute(sql`
      SELECT
        count(*) FILTER (WHERE e.status = 'active')::int AS active,
        count(*) FILTER (
          WHERE e.status = 'active' AND EXISTS (
            SELECT 1 FROM x402_l0_probes p
            WHERE p.endpoint_id = e.id AND p.probed_at > now() - interval '7 days'
          )
        )::int AS measured
      FROM x402_endpoints e
      -- 2026-09-19 再レビュー V1: ここだけ母集団が 4 つ目として残っていた。
      -- coverage7d は「カタログのどれだけを測れているか」なので、分母は §1 と同じ集合。
      WHERE ${operatorExclusionPredicate("e")} AND ${notSellerRetestRequestSourceSql()}
    `);
    const rows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as {
      active: number;
      measured: number;
    }[];
    const active = Number(rows[0]?.active ?? 0);
    const measured = Number(rows[0]?.measured ?? 0);
    return {
      activeEndpoints: active,
      measuredLast7d: measured,
      pct: pct1(measured, active),
    };
  } catch (error) {
    if (isMissingSchemaError(error)) return { activeEndpoints: 0, measuredLast7d: 0, pct: null };
    throw error;
  }
}

/**
 * 方法論が到達側として名指しする直近理由。分類はこの配列を見ない。
 * 直近が fail でも path_template でもない unverified は全部 otherNotReached。
 * body_over_cap は 402 を受け取って本文を読み切っていないので、到達失敗ではなく、この配列に入れない。
 * method_undeclared は 2026-09-02 より前に要求を送っていない記録なので、入れない。
 * method が null でも枠を分けない。
 */
export const UNVERIFIED_REACH_REASONS = [
  "rate_limited",
  "tls",
  "request_shape",
  "unsafe_target",
] as const;

export type UnverifiedBreakdownPart =
  | "notYetProbed"
  | "singleFailGateNotMet"
  | "pathTemplate"
  | "otherNotReached";

/**
 * 公開 unverified の 1 行が内訳のどの枠か。null は内訳の外（公開 pass、または公開 fail）。
 * getUnverifiedBreakdown の SQL と同じ分け方。method は受け取るが分類に使わない。
 */
export function unverifiedBreakdownPart(row: {
  method: string | null;
  verdicts: readonly string[] | null;
  reason: string | null;
}): UnverifiedBreakdownPart | null {
  if (row.verdicts === null) return "notYetProbed";
  if (publishedVerdict(row.verdicts) !== "unverified") return null;
  if (row.verdicts[0] === "fail") return "singleFailGateNotMet";
  if (row.reason === "path_template") return "pathTemplate";
  // UNVERIFIED_REACH_REASONS（rate_limited ほか）も、それ以外の残りもここ。
  // method が null でも枠を分けない。分けると内訳の和が total からずれる。
  return "otherNotReached";
}

export type UnverifiedBreakdown = {
  /** 公開判定が unverified の endpoint 総数（publishedUnverified と同じ数）。 */
  total: number;
  /** まだ 1 度もプローブしていない（ローリングの順番が来ていない）。 */
  notYetProbed: number;
  /** 直近が fail だが、公開ゲート（連続 fail 本数）に届いていない。 */
  singleFailGateNotMet: number;
  /** 直近が unverified で、理由が path_template（URL に未埋めのパラメータ）。 */
  pathTemplate: number;
  /**
   * 上の 3 枠の残り。到達失敗の理由も、method_undeclared（要求を送っていない）も、
   * body_over_cap（402 を受け取って本文を読み切っていない）も落とさずここへ入れ、4 つの和を total に保つ。
   */
  otherNotReached: number;
};

const EMPTY_UNVERIFIED: UnverifiedBreakdown = {
  total: 0,
  notYetProbed: 0,
  singleFailGateNotMet: 0,
  pathTemplate: 0,
  otherNotReached: 0,
};

/**
 * unverified が何で出来ているか（2026-09-04 外部監査 E・P1-8）。
 *
 * 方法論 §2 と観測所の abstract は「unverified の主因は method の未申告」と
 * 言い続けていた。本番実測ではそれが 1 件、unverified は 12,305 件で、実際の主因は
 * 「まだ到達していない」と「単発 fail が公開ゲートに届いていない」だった。散文で
 * 順位を書くとまた腐るので、順位を書かずに実測を出す。分類は publishedVerdict() と
 * 同じゲートで、この 4 つの合計が publishedUnverified に一致する。
 * method が null であることは枠にしない。null は GET で測る。
 * otherNotReached は未プローブ・単発 fail・path_template の残りで、到達失敗ではない理由も残す。
 */
export async function getUnverifiedBreakdown(): Promise<UnverifiedBreakdown> {
  const db = getDb();
  if (!db) return EMPTY_UNVERIFIED;
  const operatorExclusion = sql`WHERE ${operatorExclusionPredicate("e")} AND ${notSellerRetestRequestSourceSql()}`;
  try {
    const raw = await db.execute(sql`
      WITH latest AS (
        SELECT e.id, lp.verdicts, lp.reasons
        FROM x402_endpoints e
        LEFT JOIN LATERAL (
          SELECT array_agg(v.verdict ORDER BY v.probed_at DESC, v.id DESC) AS verdicts,
                 array_agg(v.fail_reason ORDER BY v.probed_at DESC, v.id DESC) AS reasons
          FROM (
            SELECT verdict, fail_reason, probed_at, id FROM x402_l0_probes p
            WHERE p.endpoint_id = e.id
            ORDER BY probed_at DESC, id DESC
            LIMIT ${MIN_CONSECUTIVE_FAILS_TO_PUBLISH}
          ) v
        ) lp ON true
        ${operatorExclusion}
      ),
      unverified AS (
        SELECT * FROM latest
        -- 未プローブは verdicts が NULL。NULL 比較は TRUE にならないので coalesce で
        -- 明示しないと、unverified の最大の塊（まだ到達していない endpoint）が
        -- 分母から静かに落ちる。実測で 12,305 が 3,497 になった経路がこれ。
        WHERE coalesce(verdicts[1], '') <> 'pass'
          AND NOT (
            coalesce(verdicts[1], '') = 'fail'
            AND cardinality(verdicts) >= ${MIN_CONSECUTIVE_FAILS_TO_PUBLISH}
            AND NOT EXISTS (SELECT 1 FROM unnest(verdicts) AS u(v) WHERE u.v <> 'fail')
          )
      )
      SELECT count(*)::int AS total,
             count(*) FILTER (WHERE verdicts IS NULL)::int AS not_yet_probed,
             count(*) FILTER (WHERE verdicts IS NOT NULL AND verdicts[1] = 'fail')::int AS single_fail,
             count(*) FILTER (WHERE verdicts IS NOT NULL AND verdicts[1] <> 'fail' AND reasons[1] = 'path_template')::int AS path_template,
             -- 上の 3 枠の残り。method が null でも外さない。4 つの和を total に保つ。
             count(*) FILTER (
               WHERE verdicts IS NOT NULL
                 AND coalesce(verdicts[1], '') <> 'fail'
                 AND coalesce(reasons[1], '') <> 'path_template'
             )::int AS other_not_reached
      FROM unverified
    `);
    const rows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as Record<
      string,
      unknown
    >[];
    const r = rows[0] ?? {};
    const total = Number(r.total ?? 0);
    const notYetProbed = Number(r.not_yet_probed ?? 0);
    const singleFailGateNotMet = Number(r.single_fail ?? 0);
    const pathTemplate = Number(r.path_template ?? 0);
    const otherNotReached = Number(r.other_not_reached ?? 0);
    return {
      total,
      notYetProbed,
      singleFailGateNotMet,
      pathTemplate,
      otherNotReached,
    };
  } catch (error) {
    if (isMissingSchemaError(error)) return EMPTY_UNVERIFIED;
    throw error;
  }
}

/** id → resource_key。/corrections の表で subject_id を人が読める名前にする（最大 500 件・1 文）。 */
export async function getEndpointNames(ids: readonly string[]): Promise<Map<string, string>> {
  const db = getDb();
  const unique = [...new Set(ids)].filter((i) => UUID_RE.test(i)).slice(0, 500);
  if (!db || unique.length === 0) return new Map();
  const raw = await db.execute(
    sql`SELECT id::text AS id, resource_key FROM x402_endpoints WHERE id = ANY(ARRAY[${sql.join(unique.map((i) => sql`${i}`), sql`, `)}]::uuid[])`,
  );
  const rows = (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as { id: string; resource_key: string }[];
  return new Map(rows.map((r) => [r.id, r.resource_key]));
}

// ============================================================
// sitemap 用: 索引に出す価値のある endpoint 頁だけを返す（2026-09-05 SEO）。
//
// /observatory/e/{id} は数千件あり、src/app/sitemap.ts はこれを列挙しない
// —— 「無限に生成できる」から、というのがその判断の理由だった。ここで返すのは
// その懸念が当たらない部分集合に限る:
//   - カタログに現在も掲載されている（status = 'active'）
//   - 公開判定が pass（測っていない頁を索引に出さない）
//   - 直近 7 日に実測がある（古い測定の頁を鮮度信号つきで出さない）
// 3 条件とも「我々が測った結果」で決まるので、生成できる URL の数は
// 測定した数を超えない。空でも例外を投げない（欠損スキーマ耐性は
// このモジュールの規約）。
//
// 上限は sitemap 規格（50,000 URL / 50MB）の半分に置く。超えた分は落とすが、
// 落ちたことが分かるように件数を返す（黙って切らない）。
// ============================================================

/** sitemap 1 本に載せる上限。規格上限 50,000 の半分。 */
export const SITEMAP_ENDPOINT_LIMIT = 25_000;

/** 索引対象とみなす測定の鮮度（日）。 */
export const SITEMAP_MEASURED_WITHIN_DAYS = 7;

export type SitemapEndpoint = { id: string; lastMeasuredAt: Date };

/**
 * opts.withL1Purchase (2026-11-29 SEO): keep only endpoints with at least one L1 purchase row before LIMIT.
 * sitemap-observatory.xml lists only endpoints with a delivered L1 purchase, but the limit used to cut the
 * pass-probed list first (production: 4,768 listed, 20,232 excluded, 25,000 read, truncated true), so
 * delivered endpoints probed earlier in the window could fall past the limit and never reach the sitemap.
 */
export async function getSitemapEndpoints(opts: { withL1Purchase?: boolean } = {}): Promise<SitemapEndpoint[]> {
  const db = getDb();
  if (!db) return [];
  const purchased = opts.withL1Purchase
    ? sql`AND EXISTS (SELECT 1 FROM x402_l1_purchases pu WHERE pu.endpoint_id = e.id AND ${sql.raw(publicPurchaseVisible("pu"))})`
    : sql``;
  try {
    const raw = await db.execute(sql`
      SELECT e.id::text AS id, lp.last_probed_at AS last_probed_at
      FROM x402_endpoints e
      LEFT JOIN LATERAL (
        SELECT array_agg(v.verdict) AS verdicts, max(v.probed_at) AS last_probed_at
        FROM (
          SELECT verdict, probed_at FROM x402_l0_probes p
          WHERE p.endpoint_id = e.id
          ORDER BY probed_at DESC, id DESC
          LIMIT ${MIN_CONSECUTIVE_FAILS_TO_PUBLISH}
        ) v
      ) lp ON true
      WHERE e.status = 'active'
        AND (lp.verdicts)[1] = 'pass'
        AND lp.last_probed_at >= now() - (${SITEMAP_MEASURED_WITHIN_DAYS} * interval '1 day')
        ${purchased}
      ORDER BY lp.last_probed_at DESC, e.id ASC
      LIMIT ${SITEMAP_ENDPOINT_LIMIT}
    `);
    const rows = (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as {
      id: string;
      last_probed_at: string | Date;
    }[];
    return rows.map((r) => ({ id: r.id, lastMeasuredAt: new Date(r.last_probed_at) }));
  } catch (error) {
    if (isMissingSchemaError(error)) return [];
    throw error;
  }
}
