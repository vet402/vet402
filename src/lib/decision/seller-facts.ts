// ============================================================
// §8.1 売り手事実。集計は純関数 assembleSellerFacts に置き、DB 読みは loadSellerFacts。
//
//   l0.status        = publishedVerdict（2 連続 fail ゲート。1 回の fail を公開しない）。連続は 30 日窓の外まで数える
//                      （窓の中に 1 本以上ある出品だけ・l0VerdictsNeededBeforeWindow・2026-11-02）。窓の中に 0 本なら
//                      unverified のままで、原因は窓の外に行があれば no_recent_probe、無ければ not_probed
//   l1.n_attempts    = 署名した試行（spent が立つ status）。署名前の拒否は数えない
//   l1.n_settled     = チェーンで確定（status = settled）
//   l1.n_inconclusive= 売り手の不履行として数えない署名済みの試行（delivery.ts の heldReasonOf）:
//                      settled かつ 4xx／決済レシートなしで 4xx（402 以外）／資金切れ期間の 402・5xx。
//                      n_attempts に含める（/purchases と同じ集合・2026-09-08／2026-09-17 拡張）。
//                      判定は rules.ts が conclusive = n_attempts − n_inconclusive（と下の l1NotCountedOf）で読む
//   （2026-09-29 監査 7 周目）1 行の分類は fix-modes.ts classifySellerRow の 1 本だけ（/sellers・記録頁・export.csv と同じ）。
//                      判定はその結果（届いたか・お金が動いたか・誰の側か）から l1NotCountedOf と l1TimelineOf を作る。
//                      「数える」＝届いた、または売り手の側（確定）。BLOCK は売り手の側（確定）の「払ったのに届かない」が
//                      最後の配達より後に 2 回以上のときだけ。facts の形（SDK・openapi と対）は変えない
//   l1.n_delivered   = delivery.ts isDelivered（settled・2xx（202 を除く）・本文が空でない）
//   l2.status        = 宣言が無ければ undeclared。あれば最後の配達の l2_schema（窓に関係なく全履歴の最後の 1 行・
//                      2026-11-02.2。窓の中に配達が無いときだけ lastDeliveryOutsideWindow を読む）:
//                      match → conform、mismatch → mismatch、それ以外（配達が無い・not_checked 等）は、出力を宣言して
//                      いれば not_checked、していなければ undeclared（未検査を mismatch とも undeclared とも書かない・
//                      2026-09-29 監査 7 周目）
//                      2026-09-29: 印（l2.reason）の無い古い mismatch は legacyL2SchemaOf で読み直す。16,000 バイトで
//                      切った JSON が読めずに「全部欠けた」と記録された行を、売り手の不一致として数えない（l2-check.ts）
//   offer_stability  = 24h 窓で (amount, asset, payTo) の実質変更 ≥ 3 → drifting
//   wash_dominated   = (raw − test − measurement) ≥ 10 かつ real ≤ その 10%
//                      test と measurement は開示して分母から外す（測った店ほど BLOCK にしない）
// trustScore はここに入れない（§8.3）。
// ============================================================
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { inputShapeHash } from "@/lib/alternatives/input-shape";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { ACCEPTED_NOT_DONE_HTTP, deliveredPredicate, isDelivered, isDeliveryHttp, isInconclusive, isUnwatchedPaidAnswer } from "@/lib/observatory/delivery";
import { classifySellerRow, ONCE_SUFFIX, type SellerRowFacts } from "@/lib/sellers/fix-modes";
import { readRecordSidesForEndpoints } from "@/lib/sellers/reader";
import { prefetchedRecordSides } from "@/lib/observatory/record-page-prefetch";
import { MIN_CONSECUTIVE_FAILS_TO_PUBLISH, publishedVerdict } from "@/lib/observatory/l0-probe";
import {
  binaryNoDeclarationReadsAsMatch,
  catalogDeclaresOutput,
  catalogDeclarationHash,
  catalogRequiredKeysCoveredBySiblingL2,
  type L2Detail,
  legacyL2SchemaOf,
  l2IsUnexplainedMismatchRow,
  l2ReadingOf,
  l2RequiredKeysOf,
  missingKeysOnlyInExample,
  type L2ReadingContext,
} from "@/lib/observatory/l2-check";
import { catalogSiblingShadowMatchForCatalog } from "@/lib/observatory/catalog-sibling-l2";
import { purchaseId as toPurchaseId } from "@/lib/ids/canonical";
import { toCaip2 } from "@/lib/observatory/chains";
import { demandShapeOf } from "@/lib/settlements/demand-shape";
import { getSettlementWindowData } from "@/lib/settlements/census";
import type { DemandShapeRow } from "@/lib/settlements/demand-shape";
import { rowsOf } from "@/lib/settlements/upsert";
import { toIsoUtc } from "@/lib/util/iso-utc";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { paytoChangeSignalsOf, type PaytoChangeSignals } from "./payto-change";
import { networkTermsOf, type NetworkTerms } from "./network-terms";
import type { Dialect, Evidence, L2Status, OfferStability, SellerFacts, VerifiedPayTo, VerifiedTerms } from "./types";
import {
  endpointIdInSql,
  fetchL1WindowPurchaseRows,
  fetchLastDeliveredPurchaseRow,
  crossListingDeliveredVisiblePurchaseSql,
  purchaseInputFromL1WindowRow,
  purchaseNetworkPayToMatchesListing,
  purchaseRowEndpointScopeSql,
  rawPurchaseMatchesListing,
  type L1PurchaseEndpointScope,
} from "./l1-window-purchases";
import {
  coerceRetestExampleCandidates,
  retestExampleQueryEnabled,
  retestExampleQueryMatches,
  RETEST_EXAMPLE_CANDIDATE_LIMIT,
  SELLER_RETEST_REQUEST_SOURCE,
  takeRetestExampleCandidates,
} from "./retest-example-query";
export { RETEST_EXAMPLE_CANDIDATE_LIMIT, takeRetestExampleCandidates } from "./retest-example-query";
import type { L1Timeline } from "./rules";
import { parseL2Detail, type PurchaseInput, type SellerRowView } from "./purchase-input";
import { pickL0Probes, siblingL0EndpointMatchSql, type L0SiblingProbeMaterial } from "./l0-sibling";
import { LISTED_PAYTO_RULES_ROW, l2CatalogSiblingShadowAt, l2ExampleQuerySiblingL2At } from "./rules-version";
import { readSharedListingPayee, type SharedListingPayeeRead } from "./shared-listing-payee";
export { parseL2Detail, type PurchaseInput, type SellerRowView };
export { pickL0Probes, L0_SIBLING_READING_NOTE } from "./l0-sibling";

export type ProbeInput = {
  probedAt: string;
  verdict: string;
  dialect: string | null;
  failReason: string | null;
  priceAmount: string | null;
  priceAsset: string | null;
  payTo: string | null;
};

/** この出品自身の購入行か（兄弟行の購入は L2 の材料にしない・2026-12-16）。 */
function isOwnListingPurchase(p: PurchaseInput): boolean {
  return p.siblingListing !== true;
}
/**
 * 売り手の不履行として数えない理由（数える行は null）。「数える」の意味は全面で 1 つ（2026-09-29 監査 7 周目）:
 * **売り手の記録に数える＝届いた、または /sellers が売り手の側（確定）に置いた**。それ以外の署名した行は数えない。
 *   settlement_unknown  お金が動いたか未確定（照合待ち・遅延回収の待ち・決済の結び付いていない空の 2xx）。WARN
 *   vet402_side         vet402 の側
 *   no_charge           課金なしで断られた・無料で答えた
 *   held                判定保留（held_reason）
 *   unconfirmed         売り手の側だが 1 日だけ（once）
 *   unproven            それ以外の not sorted（vet402 に落ち度が無いと示せない等）。お金が動いていれば WARN
 */
export type NotCountedReason = "vet402_side" | "held" | "no_charge" | "unproven" | "unconfirmed" | "settlement_unknown";

const NO_CHARGE_MODES: ReadonlySet<string> = new Set(["refused_no_charge", "answered_no_charge"]);

type PurchaseDecl = { method: string | null; declaredSchema: unknown; declaredInput?: unknown };

/** held_reason があり facts.l1.n_inconclusive に入る行。S1-1 seller_fixable_input で売り手の側に数える行は除く。 */
function purchaseHeldAsInconclusive(p: PurchaseInput, decl: PurchaseDecl, now: number = Date.now()): boolean {
  const view = p.sellerView ?? rowViewOf(p, decl, now);
  if (view.bucket === "seller") return false;
  return isInconclusive({
    status: p.status,
    httpStatusPaid: p.httpStatusPaid,
    txHash: p.txHash,
    attemptedAt: p.attemptedAt,
    network: p.network,
  });
}

/** 行の分類。sellerView（/sellers と同じ 1 本から読んだ分類）が無ければ同じ関数を行の事実だけで当てる。 */
export function rowViewOf(
  p: PurchaseInput,
  endpoint: { method: string | null; declaredSchema: unknown; declaredInput?: unknown },
  now: number = Date.now(),
): SellerRowView {
  if (p.sellerView) return p.sellerView;
  const facts: SellerRowFacts = {
    endpointId: "",
    status: p.status,
    httpStatusPaid: p.httpStatusPaid,
    txHash: p.txHash,
    attemptedAt: toIsoUtc(p.attemptedAt) ?? p.attemptedAt,
    network: p.network,
    method: endpoint.method,
    meta: p.asyncResultDelivered === true ? { ...(p.requestMeta ?? {}), asyncDelivered: true } : (p.requestMeta ?? null),
    schema: endpoint.declaredSchema ?? null,
    declaredInput: endpoint.declaredInput ?? null,
    unpaidStatus: null,
    selection: null,
    verifyReason: null,
    amountUnits: p.amountUnits ?? null,
    payer: p.payer ?? null,
    payloadNonEmpty: p.payloadNonEmpty,
    settlementConfirmed: p.settlementConfirmed ?? null,
    authNonce: p.authNonce ?? null,
  };
  const c = classifySellerRow(facts, { now });
  return { bucket: c.bucket, modeKey: c.mode?.key ?? null, held: c.held, money: c.money, delivered: c.delivered };
}

/** お金が動いたか未確定で、届いた形の中身も無い行（判定は WARN・l1_empty_2xx_settlement_unknown）。 */
function isSettlementUnknown(v: SellerRowView, p: PurchaseInput): boolean {
  if (v.money !== "unknown" || v.delivered) return false;
  const answered = isDeliveryHttp(p.httpStatusPaid) && p.payloadNonEmpty === true;
  if (v.bucket === "pending") return !answered;
  return isDeliveryHttp(p.httpStatusPaid) && p.payloadNonEmpty !== true;
}

/** 売り手の不履行として数えない理由（上の NotCountedReason）。分類（SellerRowView）だけから決める。 */
export function notCountedReasonOf(v: SellerRowView, p: PurchaseInput): NotCountedReason | null {
  if (v.delivered || v.bucket === "seller") return null;
  if (isSettlementUnknown(v, p)) return "settlement_unknown";
  if (v.bucket === "vet402") return "vet402_side";
  if (v.modeKey !== null && NO_CHARGE_MODES.has(v.modeKey)) return "no_charge";
  if (v.bucket === "pending" || v.held !== null) return "held";
  if (v.modeKey !== null && v.modeKey.endsWith(ONCE_SUFFIX)) return "unconfirmed";
  return "unproven";
}

/**
 * お金が動いて届かなかった行（l1_paid_not_delivered の材料）。vet402 の側・判定保留（held_reason）は入れない。
 * このうち売り手の側（確定）の行だけが BLOCK の根拠になる（rules.ts L1_PAID_UNDELIVERED_BLOCK）。
 * 2026-12-08: 202 Accepted と HTTP の答えが無い行（vet402 が結果を見届けなかった・delivery.ts isUnwatchedPaidAnswer）は、
 * 売り手の側（確定）でない限り入れない。202 は結果を取りに行っていない、応答なしは vet402 が待ちを打ち切った。
 */
function isPaidUndelivered(v: SellerRowView, p: Pick<PurchaseInput, "httpStatusPaid">): boolean {
  if (v.money !== "moved" || v.delivered || v.bucket === "vet402" || v.held !== null) return false;
  return v.bucket === "seller" || !isUnwatchedPaidAnswer(p.httpStatusPaid);
}

/**
 * 2026-12-08: お金が動いて、vet402 が結果を見届けなかった行（isPaidUndelivered から外した 202・応答なし）。
 * 売り手の非には数えないが、払う側には「払っても結果が返らなかった」材料なので、判定の l1_paid_result_unseen（WARN・
 * allow_without_l1 でも免除しない）に使う。
 */
function isPaidResultUnseen(v: SellerRowView, p: Pick<PurchaseInput, "httpStatusPaid">): boolean {
  if (v.money !== "moved" || v.delivered || v.bucket === "vet402" || v.bucket === "seller" || v.held !== null) return false;
  return isUnwatchedPaidAnswer(p.httpStatusPaid);
}

/**
 * 窓内の署名行のうち、isPaidUndelivered に該当する件数（l1TimelineOf の n_paid_undelivered と同じ）。
 * l1CountsOf は full timeline を走らせずここだけ使う。
 */
export function l1SettledNotDeliveredCount(input: L1Input, now: number = Date.now()): number {
  const rows = signedViews(input, now);
  return rows.filter((x) => isPaidUndelivered(x.v, x.p)).length;
}

export function l1CountsOf(
  purchases: readonly PurchaseInput[],
  endpoint: Pick<L1Input, "declaredSchema" | "method" | "declaredInput">,
  now: number = Date.now(),
): {
  paid_attempts: number;
  delivered: number;
  settled_not_delivered: number;
  last_delivered_at: string | null;
  last_attempt_at_in_window: string | null;
} {
  const input: L1Input = { purchases: [...purchases], ...endpoint };
  const signed = purchases.filter((p) => SIGNED_STATUSES.has(p.status));
  const conclusiveSettled = signed.filter((p) => p.status === "settled" && !isInconclusive(p));
  const delivered = conclusiveSettled.filter((p) => isDelivered(p)).length;
  const settledNotDelivered = l1SettledNotDeliveredCount(input, now);
  let lastInWindow: string | null = null;
  for (const p of signed) {
    const iso = toIsoUtc(p.attemptedAt) ?? p.attemptedAt;
    if (lastInWindow === null || epoch(iso) > epoch(lastInWindow)) lastInWindow = iso;
  }
  return {
    paid_attempts: signed.length,
    delivered,
    settled_not_delivered: settledNotDelivered,
    last_delivered_at: l1LastDeliveredAtForCounts(input, now),
    last_attempt_at_in_window: lastInWindow,
  };
}

function l1LastDeliveredAtForCounts(input: L1Input, now: number): string | null {
  const rows = signedViews(input, now);
  const lastDeliveredInWindow = rows.find((x) => x.v.delivered) ?? null;
  const newer = (a: string | null | undefined, b: string | null | undefined): string | null => {
    const ta = epoch(a);
    const tb = epoch(b);
    if (!Number.isFinite(ta)) return Number.isFinite(tb) ? (b as string) : null;
    if (!Number.isFinite(tb)) return a as string;
    return ta >= tb ? (a as string) : (b as string);
  };
  return toIsoUtc(newer(lastDeliveredInWindow?.p.attemptedAt ?? null, input.lastDeliveredAt ?? null));
}

function l1CountsUsingTimeline(
  purchases: readonly PurchaseInput[],
  endpoint: Pick<L1Input, "declaredSchema" | "method" | "declaredInput">,
  timeline: L1Timeline,
): ReturnType<typeof l1CountsOf> {
  const signed = purchases.filter((p) => SIGNED_STATUSES.has(p.status));
  const conclusiveSettled = signed.filter((p) => p.status === "settled" && !isInconclusive(p));
  const delivered = conclusiveSettled.filter((p) => isDelivered(p)).length;
  let lastInWindow: string | null = null;
  for (const p of signed) {
    const iso = toIsoUtc(p.attemptedAt) ?? p.attemptedAt;
    if (lastInWindow === null || epoch(iso) > epoch(lastInWindow)) lastInWindow = iso;
  }
  return {
    paid_attempts: signed.length,
    delivered,
    settled_not_delivered: timeline.n_paid_undelivered,
    last_delivered_at: timeline.last_delivered_at,
    last_attempt_at_in_window: lastInWindow,
  };
}

export function l1McpDeliveryCounts(
  input: L1Input,
  now: number = Date.now(),
): {
  paid_attempts: number;
  delivered: number;
  settled_not_delivered: number;
  last_delivered_at: string | null;
  last_attempt_at_in_window: string | null;
} {
  return l1CountsOf(input.purchases, input, now);
}

export function purchaseDeclaresOutput(l2Detail: PurchaseInput["l2Detail"]): boolean {
  return typeof l2Detail?.declarationHash === "string" && l2Detail.declarationHash !== "";
}

export type SellerFactsInput = {
  /** newest first */
  probes: ProbeInput[];
  /**
   * 2026-11-02: 窓より前の直近のプローブの verdict（新しい順）。l0.status の連続 fail を数えるためだけの材料で、
   * loadSellerFacts が必要なときだけ読む（l0VerdictsNeededBeforeWindow）。verdict の語だけを持たせて、
   * offer_stability・availability・観測時刻へ混ざらない形にしている。
   */
  l0VerdictsBeforeWindow?: readonly string[];
  /** newest first */
  purchases: PurchaseInput[];
  settlements30d: { raw: number; real: number; test: number; measurement?: number; uniquePayersReal: number };
  /** wash_flag = 'none' の支払者行。省略時は demand_shape を載せない。 */
  demandShapeRows?: readonly DemandShapeRow[];
  payees: string[];
  declaredSchema: unknown | null;
  /** 2026-09-29: 帰属の判定に使う出品の宣言メソッドと宣言の要約（declared_input）。 */
  method?: string | null;
  declaredInput?: unknown;
  /**
   * 全履歴での最終試行時刻（ISO8601 UTC）。`purchases` から導かない——あちらは
   * 直近 30 日 / 200 行の窓なので、窓の外の試行が「一度も無い」に化ける。
   */
  lastAttemptAt: string | null;
  /**
   * 2026-09-29.2: 全履歴での最後の署名した試行と最後の配達（ISO8601 UTC）。窓の外の試行を「一度も無い」と
   * 読まないため（l1_stale）。省略時は purchases（窓の中）から導く。
   */
  lastSignedAttemptAt?: string | null;
  lastDeliveredAt?: string | null;
  /**
   * 2026-11-02.2: 窓の中（purchases）に配達が無いときの、全履歴の最後の配達 1 行。L2 を読むためだけの材料で、
   * loadSellerFacts が必要なときだけ読む（l2NeedsDeliveryOutsideWindow）。L1 の数・並びには混ぜない。
   */
  lastDeliveryOutsideWindow?: PurchaseInput | null;
  /**
   * 2026-12-24: 同じ resource_id の兄弟（exampleQuerySibling を除く）の全履歴の最後の L2 読める配達。
   * loadSellerFacts が判定用に includeSiblingPurchases で、この出品自身の届いた行が 1 つも無いときだけ読む。
   */
  lastSiblingL2DeliveryOutsideWindow?: PurchaseInput | null;
  /** 2027-01-02.1: 窓外の例クエリ兄弟 L2 用の最後の配達（通常兄弟とは別枠）。 */
  lastExampleQueryL2Outside?: PurchaseInput | null;
  /** 2026-12-24: 兄弟行 endpoint id → declared_schema（L2 兄弟フォールバックの必須キー照合）。 */
  siblingDeclaredSchemaByEndpointId?: Readonly<Record<string, unknown | null>>;
  /** 2026-12-24.2: 自分に L0 が 1 件でもあれば true（loadSellerFacts が判定用にだけセット）。 */
  ownHasAnyL0Probe?: boolean;
  /** 2026-12-24.2: 兄弟 L0 の材料（自分に L0 が無いときだけ）。 */
  siblingL0?: L0SiblingProbeMaterial | null;
  listingNetwork?: string | null;
  listingPayTo?: string | null;
  /** 2027-01-01.1: 兄弟購入の catalogSibling / bodyHead 読み直し（decide の now で門）。 */
  catalogSiblingShadowEnabled?: boolean;
  /** 2027-01-02.1: 例クエリの兄弟購入を L2 に読む（decide の now で門）。 */
  exampleQuerySiblingL2Enabled?: boolean;
};

/** 署名した（＝支払い済み・spent が立つ）status。§6.2 の n_attempts。 */
export const SIGNED_STATUSES = new Set([
  "settled",
  "settle_claimed",
  "settle_claim_refuted",
  "settle_claimed_unverifiable",
  "delivered_no_receipt",
  "settle_failed",
]);

/** delivery.ts isDelivered と同じ述語の SQL（deliveredPredicate の別名なし）。 */
const DELIVERED_ROW_SQL = deliveredPredicate();

/** SIGNED_STATUSES の SQL リテラル列（定数だけから作る・利用者入力は通らない）。 */
const SIGNED_STATUS_SQL_LIST = [...SIGNED_STATUSES].map((v) => `'${v.replace(/[^a-z_]/g, "")}'`).join(",");

export const DRIFT_CHANGES_PER_24H = 3;
export const WASH_DOMINATED_MIN_RAW = 10;
export const WASH_DOMINATED_REAL_SHARE = 0.1;

const DIALECTS = new Set(["v1", "v2", "both", "unpayable", "mpp"]);

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

/**
 * 2026-11-02: 窓より前を何本読めば公開判定（publishedVerdict）の連続 fail を数え切れるか。
 *
 * loadSellerFacts のプローブは 30 日窓で読む。失敗している出品はプローブの間隔が空くので、2 本目の fail が
 * 窓から落ちると /decision だけ unverified（l0_unverified_single_fail・WARN）と答え、同じプローブを窓なしで読む
 * L0 の export と記録ページは fail と出していた。窓の中に 1 本以上あって全部 fail で、本数がゲートに届かないとき
 * だけ足りない本数を返す。窓の中に 0 本の出品は 0（答えを変えない）。
 */
export function l0VerdictsNeededBeforeWindow(probesNewestFirst: readonly ProbeInput[]): number {
  const n = probesNewestFirst.length;
  if (n === 0 || n >= MIN_CONSECUTIVE_FAILS_TO_PUBLISH) return 0;
  return probesNewestFirst.every((p) => p.verdict === "fail") ? MIN_CONSECUTIVE_FAILS_TO_PUBLISH - n : 0;
}

/**
 * L2 を読める配達か。2026-12-08: 202 の後に結果を取りに行って届いた行（asyncResultDelivered）は、L1 では届いたに数えるが、
 * 有料の応答の本文は 202 の受付なので L2（宣言との照合）の材料にしない。L2 は本文を見た最後の配達を読む。
 * 2026-12-09.1: 取りに行った結果の本文に L2 を当てた行（async-result-follow.ts が l2_schema と raw_response_meta.l2 を書いた
 * 行・l2Detail がある）は読む。2026-12-08.2 のときに届いた 202 の行は l2Detail が無いので、今までどおり読まない。
 */
export function isL2ReadableDelivery(p: PurchaseInput): boolean {
  if (!isDelivered(p)) return false;
  if (p.httpStatusPaid !== ACCEPTED_NOT_DONE_HTTP) return true;
  // 2026-12-09 監査 5 回目: 包みを開いても宣言と合わなかった行（async_result_shape_unverified）は L2 の材料にしない。
  // 読むと、その前の 200 の配達の L2 を押しのけて ALLOW→WARN・BLOCK→WARN に動かす。
  return (
    p.asyncResultDelivered === true &&
    p.l2Detail !== null &&
    p.l2Detail !== undefined &&
    p.l2Detail.reason !== "async_result_shape_unverified"
  );
}

/** 窓の中で L2 を読める最後の配達（新しい順）。facts.l1.n_delivered と同じ述語から、取りに行って届いた 202 を除いたもの。 */
function latestDeliveredInWindow(purchases: readonly PurchaseInput[]): PurchaseInput | null {
  return purchases.find((p) => isOwnListingPurchase(p) && isL2ReadableDelivery(p) && !isInconclusive(p)) ?? null;
}

function l2ReadableSigned(p: PurchaseInput): boolean {
  return isL2ReadableDelivery(p) && !isInconclusive(p);
}

/** 2026-12-24: 例クエリの兄弟行は L2 兄弟フォールバックに使わない（2027-01-02.1 より前・影無し）。 */
export function isSiblingL2FallbackCandidate(p: PurchaseInput): boolean {
  return p.siblingListing === true && p.exampleQuerySibling !== true;
}

/** 自身の届いた配達が 1 行でもあれば兄弟の L2 は読まない（L2 用に読めない行だけが在っても）。 */
function ownHasAnyDelivered(
  purchases: readonly PurchaseInput[],
  lastDeliveryOutsideWindow: PurchaseInput | null | undefined,
): boolean {
  if (purchases.some((p) => isOwnListingPurchase(p) && isDelivered(p))) return true;
  const outside = lastDeliveryOutsideWindow ?? null;
  return outside !== null && isOwnListingPurchase(outside) && isDelivered(outside);
}

export type L2DeliveryPick = { delivery: PurchaseInput; fromSibling: boolean; staleMismatchOverride?: boolean };

type ExampleL2Use = "use" | "block" | "skip";

function shadowMatchForPurchase(
  p: PurchaseInput,
  input: Pick<SellerFactsInput, "declaredSchema" | "catalogSiblingShadowEnabled">,
): boolean | null {
  const l2ForSibling = p.l2Detail as L2Detail | null | undefined;
  return catalogSiblingShadowMatchForCatalog(input.declaredSchema, l2ForSibling, {
    shadowEnabled: input.catalogSiblingShadowEnabled === true,
    bodyHead: p.bodyHead,
    contentType: p.contentType,
  });
}

function exampleQueryL2Use(p: PurchaseInput, shadowMatch: boolean | null, currentHash: string | null): ExampleL2Use {
  if (!l2ReadableSigned(p)) return "skip";
  if (shadowMatch === true) return "use";
  const cs = (
    p.l2Detail as { catalogSibling?: { status?: string; declarationHash?: string | null } } | null | undefined
  )?.catalogSibling;
  // 答えを下げてよいのは、今の宣言と比べて必須キーが欠けていた時だけ。比べていない記録は、見本が無いのと同じ扱い
  if (currentHash != null && cs?.status === "mismatch" && cs.declarationHash === currentHash) return "block";
  return "skip";
}

function examplePaidThisListing(
  p: PurchaseInput,
  network: string | null | undefined,
  payTo: string | null | undefined,
): boolean {
  return purchaseNetworkPayToMatchesListing(p.network, p.payTo ?? null, network ?? null, payTo ?? null);
}

function l2ReadingContextOf(p: PurchaseInput): L2ReadingContext {
  return { answerCheck: p.answerCheck };
}

function l2ReadingForPurchase(p: PurchaseInput, catalogDeclaredSchema: unknown): string | null {
  return l2ReadingOf(
    {
      l2Schema: p.l2Schema,
      l2Detail: p.l2Detail,
      bodyHead: p.bodyHead,
      contentType: p.contentType,
    },
    catalogDeclaredSchema,
    l2ReadingContextOf(p),
  );
}

function staleMismatchOverrideQualifies(p: PurchaseInput, catalogDeclaredSchema: unknown): boolean {
  // この掲載の目録が JSON のキーを宣言しているなら、画像・ファイルの合格はその宣言を満たしたことにならない。
  if (catalogDeclaresOutput(catalogDeclaredSchema)) return false;
  if (binaryNoDeclarationReadsAsMatch(p, l2ReadingContextOf(p), catalogDeclaredSchema)) return true;
  if (p.l2Schema !== "match") return false;
  const d = p.l2Detail;
  return Boolean(d && typeof d === "object" && "binary" in d && (d as Record<string, unknown>).binary);
}

/**
 * 自身の最新が「欠けたキーの無い不一致」の時、それより新しい届いた購入のうち最新の 1 件だけを見る。その 1 件が不一致・未確認・
 * この掲載と別の network なら置き換えない（それより古い合格は探さない）。見るのは 30 日の窓の購入だけ（窓の外だけの
 * 購入では、どちらに読んでも推奨は l1_stale の WARN のまま）。同じ時刻に複数あれば、全部が条件を満たす時だけ使う。
 */
function findStaleMismatchL2Override(
  input: Pick<SellerFactsInput, "purchases" | "declaredSchema" | "listingNetwork">,
  current: PurchaseInput,
): PurchaseInput | null {
  if (!l2IsUnexplainedMismatchRow({ l2Schema: current.l2Schema, l2Detail: current.l2Detail })) return null;
  const t0 = epoch(current.attemptedAt);
  if (!Number.isFinite(t0)) return null;
  const newer = input.purchases.filter((p) => {
    const t = epoch(p.attemptedAt);
    return (
      Number.isFinite(t) &&
      t >= t0 - 1 &&
      l2ReadableSigned(p) &&
      (isOwnListingPurchase(p) || isSiblingL2FallbackCandidate(p))
    );
  });
  if (newer.length === 0) return null;
  const latestT = Math.max(...newer.map((p) => epoch(p.attemptedAt)));
  const latest = newer.filter((p) => epoch(p.attemptedAt) === latestT);
  const usable = (p: PurchaseInput) =>
    staleMismatchOverrideQualifies(p, input.declaredSchema) &&
    Boolean(input.listingNetwork) &&
    p.network === input.listingNetwork;
  return latest.every(usable) ? latest[0]! : null;
}

/**
 * 自身の最新 L2 読みが match でも mismatch でもないとき、own より新しい兄弟 1 件だけを見る（2027-01-02.1 の門）。
 * 使えるのは影が今の目録宣言と完全に match（shadowMatch === true）のときだけ。
 */
function findNewerShadowSiblingForUncheckedOwn(
  input: Pick<
    SellerFactsInput,
    | "purchases"
    | "declaredSchema"
    | "catalogSiblingShadowEnabled"
    | "exampleQuerySiblingL2Enabled"
    | "listingNetwork"
    | "listingPayTo"
  >,
  own: PurchaseInput,
): PurchaseInput | null {
  const t0 = epoch(own.attemptedAt);
  if (!Number.isFinite(t0)) return null;
  const enabled = input.exampleQuerySiblingL2Enabled === true;
  const currentHash = catalogDeclarationHash(input.declaredSchema);
  const newer = input.purchases
    .filter((p) => {
      const t = epoch(p.attemptedAt);
      return p.siblingListing === true && l2ReadableSigned(p) && Number.isFinite(t) && t > t0;
    })
    .sort((a, b) => epoch(b.attemptedAt) - epoch(a.attemptedAt));
  const sibling = newer[0];
  if (!sibling) return null;
  if (!examplePaidThisListing(sibling, input.listingNetwork, input.listingPayTo)) return null;
  const shadowMatch = shadowMatchForPurchase(sibling, input);
  if (sibling.exampleQuerySibling === true) {
    if (!enabled) return null;
    if (exampleQueryL2Use(sibling, shadowMatch, currentHash) !== "use") return null;
    return sibling;
  }
  return shadowMatch === true ? sibling : null;
}

/**
 * L2 を読む配達 1 行。own はこの出品自身の最後の配達（選び方は兄弟を読む前と同じ・assembleSellerFacts）で、あればそれだけを読む。
 * 自身の配達が 1 つも無いときだけ、兄弟の最新の読める配達を読み、match のときだけ使う。
 */
export function pickL2Delivery(
  input: Pick<
    SellerFactsInput,
    | "purchases"
    | "declaredSchema"
    | "lastDeliveryOutsideWindow"
    | "lastSiblingL2DeliveryOutsideWindow"
    | "lastExampleQueryL2Outside"
    | "siblingDeclaredSchemaByEndpointId"
    | "catalogSiblingShadowEnabled"
    | "exampleQuerySiblingL2Enabled"
    | "listingNetwork"
    | "listingPayTo"
  >,
  own: PurchaseInput | null,
): L2DeliveryPick | null {
  if (own) {
    const reading = l2ReadingForPurchase(own, input.declaredSchema);
    if (reading === "match" || reading === "mismatch") return { delivery: own, fromSibling: false };
    if (input.exampleQuerySiblingL2Enabled === true) {
      const shadowSibling = findNewerShadowSiblingForUncheckedOwn(input, own);
      if (shadowSibling) return { delivery: shadowSibling, fromSibling: true };
    }
    return { delivery: own, fromSibling: false };
  }
  if (ownHasAnyDelivered(input.purchases, input.lastDeliveryOutsideWindow)) return null;

  const enabled = input.exampleQuerySiblingL2Enabled === true;
  const pool = [
    ...input.purchases,
    ...(input.lastSiblingL2DeliveryOutsideWindow ? [input.lastSiblingL2DeliveryOutsideWindow] : []),
    ...(input.lastExampleQueryL2Outside ? [input.lastExampleQueryL2Outside] : []),
  ]
    .filter((p) => p.siblingListing === true && l2ReadableSigned(p))
    .sort((a, b) => epoch(b.attemptedAt) - epoch(a.attemptedAt));

  let examplesOpen = true;
  const currentHash = catalogDeclarationHash(input.declaredSchema);
  for (const sibling of pool) {
    if (sibling.exampleQuerySibling === true) {
      if (!enabled || !examplesOpen) continue;
      if (!examplePaidThisListing(sibling, input.listingNetwork, input.listingPayTo)) continue;
      const use = exampleQueryL2Use(sibling, shadowMatchForPurchase(sibling, input), currentHash);
      if (use === "skip") {
        examplesOpen = false;
        continue;
      }
      if (use === "block") return null;
      return { delivery: sibling, fromSibling: true };
    }
    if (l2ReadingForPurchase(sibling, input.declaredSchema) !== "match") return null;
    const shadowMatch = shadowMatchForPurchase(sibling, input);
    const sibSchema =
      (sibling.endpointId && input.siblingDeclaredSchemaByEndpointId
        ? input.siblingDeclaredSchemaByEndpointId[sibling.endpointId]
        : null) ?? null;
    const covered =
      shadowMatch !== null
        ? shadowMatch
        : catalogRequiredKeysCoveredBySiblingL2(
            input.declaredSchema,
            sibling.l2Detail as L2Detail | null | undefined,
            sibSchema,
          );
    if (covered !== true) return null;
    return { delivery: sibling, fromSibling: true };
  }
  return null;
}

/**
 * 2026-11-02.2: 全履歴の最後の配達を読みに行くか。L2 は「最後の配達」を読む規則で、窓に関係しない。
 * 窓で切ると、確かめた不一致が時間だけで not_checked（BLOCK → WARN）に下がる。カタログ null でも、窓の中に
 * 配達が無く全履歴に配達があれば最後の配達を 1 行読む。購入の行に宣言があるかは読むまで分からない。
 */
export function l2NeedsDeliveryOutsideWindow(input: Pick<SellerFactsInput, "purchases" | "declaredSchema" | "lastDeliveredAt">): boolean {
  if (!input.lastDeliveredAt) return false;
  if (latestDeliveredInWindow(input.purchases) !== null) return false;
  // カタログ null でも購入の行に宣言が載っているかは読むまで分からない。
  return true;
}

/** facts.l0.status。窓の中の新しい順に、窓より前の verdict を続けて公開規則へ渡す。 */
function l0StatusOf(probesNewestFirst: readonly ProbeInput[], verdictsBeforeWindow: readonly string[] = []) {
  return publishedVerdict([...probesNewestFirst.map((p) => p.verdict), ...verdictsBeforeWindow]);
}

export function offerStabilityOf(probesNewestFirst: readonly ProbeInput[]): OfferStability {
  const passes = probesNewestFirst.filter((p) => p.verdict === "pass");
  if (passes.length < 2) return "unknown";
  const asc = [...passes].reverse();
  const key = (p: ProbeInput) => `${p.priceAmount ?? ""}|${(p.priceAsset ?? "").toLowerCase()}|${(p.payTo ?? "").toLowerCase()}`;
  const changes: number[] = [];
  for (let i = 1; i < asc.length; i++) {
    if (key(asc[i]) !== key(asc[i - 1])) changes.push(Date.parse(asc[i].probedAt));
  }
  for (let i = 0; i < changes.length; i++) {
    let n = 1;
    for (let j = i + 1; j < changes.length && changes[j] - changes[i] <= 86_400_000; j++) n++;
    if (n >= DRIFT_CHANGES_PER_24H) return "drifting";
  }
  return "stable";
}

/** 判定（rules.ts decidePayer）へ渡す、売り手の不履行として数えない署名済みの試行の数と内訳。 */
export type L1NotCounted = { total: number; by: Record<NotCountedReason, number> };

type L1Input = Pick<SellerFactsInput, "purchases" | "declaredSchema" | "method" | "declaredInput" | "lastSignedAttemptAt" | "lastDeliveredAt">;

/** 窓の中の署名した行（新しい順）と、それぞれの分類。 */
function signedViews(input: L1Input, now: number): { p: PurchaseInput; v: SellerRowView; reason: NotCountedReason | null; t: number }[] {
  const decl = { method: input.method ?? null, declaredSchema: input.declaredSchema, declaredInput: input.declaredInput ?? null };
  // newest first（loadSellerFacts の ORDER BY）。念のため時刻で並べ直す（同時刻は元の順）。
  return input.purchases
    .filter((p) => SIGNED_STATUSES.has(p.status))
    .map((p, i) => ({ p, i, t: epoch(p.attemptedAt) }))
    .sort((a, b) => (Number.isFinite(b.t) && Number.isFinite(a.t) && b.t !== a.t ? b.t - a.t : a.i - b.i))
    .map(({ p, t }) => {
      const v = rowViewOf(p, decl, now);
      return { p, v, reason: notCountedReasonOf(v, p), t };
    });
}

/**
 * 署名した試行のうち、売り手の不履行として数えないもの（classifySellerRow の結果から・/sellers と同じ）。
 * facts には載せない（公開の facts の形は SDK・openapi と対で、変えない）。理由は判定の reason_codes（l1_not_counted_*）に出る。
 */
export function l1NotCountedOf(input: Pick<SellerFactsInput, "purchases" | "declaredSchema" | "method" | "declaredInput">, now: number = Date.now()): L1NotCounted {
  const by: Record<NotCountedReason, number> = { vet402_side: 0, held: 0, no_charge: 0, unproven: 0, unconfirmed: 0, settlement_unknown: 0 };
  let total = 0;
  for (const x of signedViews(input, now)) {
    if (x.reason === null) continue;
    by[x.reason]++;
    total++;
  }
  return { total, by };
}

/**
 * 時刻（ISO8601 か Postgres の ::text "2026-09-26 09:56:04.556+09"）をミリ秒へ。読めなければ NaN。
 * toIsoUtc と同じ解釈（new Date）を使う——セッションの TZ が UTC でない DB（手元の検査 DB は +09）でも
 * 同じ瞬間を指す（2026-09-29 の DB テストで "+09" を NaN にして未配達を 0 と数えた不具合の再発防止）。
 */
const epoch = (iso: string | null | undefined): number => {
  if (!iso) return Number.NaN;
  const iso8601 = toIsoUtc(iso);
  return iso8601 === null ? Number.NaN : Date.parse(iso8601);
};

/** 確認待ち（pending かつ 2xx で中身あり）。答えは返り、お金の確認がまだの行。空の 2xx（isSettlementUnknown）は含めない。 */
export function isAwaitingConfirmationRow(
  v: SellerRowView,
  p: Pick<PurchaseInput, "httpStatusPaid" | "payloadNonEmpty">,
): boolean {
  if (v.bucket !== "pending") return false;
  return isDeliveryHttp(p.httpStatusPaid) && p.payloadNonEmpty === true;
}

export type L1AwaitingConfirmation = {
  in_window: number;
  since_last_delivery: number;
  newest_at: string | null;
};

/**
 * l1TimelineOf と同じ署名行・同じ分類から確認待ちを数える（盲検の行は呼び手が purchases から除いて渡す）。
 * lastDeliveredAt は応答に出す最後の配達（兄弟行・窓の外も含む）。文が「newer」と言う相手と同じ時刻で比べる。
 * 時刻が読めない行は、配達がある時は「新しい」と言わない。
 */
function awaitingConfirmationOf(rows: ReturnType<typeof signedViews>, lastDeliveredAt: string | null): L1AwaitingConfirmation {
  const awaiting = rows.filter((x) => isAwaitingConfirmationRow(x.v, x.p));
  const last = epoch(lastDeliveredAt);
  return {
    in_window: awaiting.length,
    since_last_delivery: lastDeliveredAt === null ? awaiting.length : awaiting.filter((x) => x.t > last).length,
    newest_at: toIsoUtc(awaiting[0]?.p.attemptedAt ?? null),
  };
}

export function l1AwaitingConfirmationOf(input: L1Input, now: number = Date.now()): L1AwaitingConfirmation {
  return awaitingConfirmationOf(signedViews(input, now), l1TimelineOf(input, now).last_delivered_at);
}

/**
 * 判定（rules.ts decidePayer）へ渡す窓の中の並び（2026-09-29.2・2026-09-29 監査 7 周目で分類を 1 本にした）。
 *
 * 「数える」は l1NotCountedOf の裏返し＝届いた行と、売り手の側（確定）の行。お金が動いて届かなかった行
 * （isPaidUndelivered）は、最後の配達より後に 1 回でもあれば WARN、そのうち売り手の側（確定）が 2 回以上なら BLOCK。
 * 実例: cnvrt.ing/api/analyze-image は決済済み・HTTP 500 が 2 回だが /sellers は not sorted（vet402 unproven）。
 * 以前は BLOCK だった（売り手への誤った非難）。今は WARN。
 */
export function l1TimelineOf(input: L1Input, now: number = Date.now()): L1Timeline {
  const rows = signedViews(input, now);
  const counted = rows.filter((x) => x.reason === null);
  const lastDeliveredInWindow = rows.find((x) => x.v.delivered) ?? null;
  // 2026-12-16: 兄弟行（買い直しなど・siblingListing）の購入は「良い方の材料」だけ: loadSellerFacts が兄弟の行を
  // 配達だけに絞って渡す（失敗・払ったのに届かなかった・決済が未確定・結果を見届けていない・売り手の側の失敗は主行の行だけ）。
  // 「払ったのに届かなかった」を打ち消す区切り（cut）と「最新の数えた試行」も主行の行だけで決める。兄弟の配達は売り手が
  // 選んだ URL と本文で買うので、主行の失敗を打ち消すと通りやすい要求で WARN を外せてしまう。
  const lastOwnDeliveredInWindow = rows.find((x) => x.v.delivered && isOwnListingPurchase(x.p)) ?? null;
  const cut = lastOwnDeliveredInWindow ? lastOwnDeliveredInWindow.t : Number.NEGATIVE_INFINITY;
  // 最後の配達より**後**（同時刻は後に数えない）。配達が無ければ窓の中の全部。
  // 時刻が読めない行は数える（払う側に慎重: 読めないことを理由に BLOCK・WARN を逃さない）。
  const afterCut = (x: { t: number }): boolean => !Number.isFinite(x.t) || x.t > cut;
  const paidUndelivered = rows.filter((x) => isPaidUndelivered(x.v, x.p));
  const paidSince = paidUndelivered.filter(afterCut);
  const latest = counted.find((x) => isOwnListingPurchase(x.p)) ?? null;
  const newer = (a: string | null | undefined, b: string | null | undefined): string | null => {
    const ta = epoch(a);
    const tb = epoch(b);
    if (!Number.isFinite(ta)) return Number.isFinite(tb) ? (b as string) : null;
    if (!Number.isFinite(tb)) return a as string;
    return ta >= tb ? (a as string) : (b as string);
  };
  const lastDeliveredAt = toIsoUtc(newer(lastDeliveredInWindow?.p.attemptedAt ?? null, input.lastDeliveredAt ?? null));
  const awaiting = awaitingConfirmationOf(rows, lastDeliveredAt);
  return {
    n_counted: counted.length,
    n_paid_undelivered: l1SettledNotDeliveredCount(input, now),
    n_paid_undelivered_since_delivery: paidSince.length,
    n_paid_undelivered_seller_side_since_delivery: paidSince.filter((x) => x.v.bucket === "seller").length,
    n_settlement_unknown_since_delivery: rows.filter((x) => x.reason === "settlement_unknown" && afterCut(x)).length,
    n_paid_result_unseen_since_delivery: rows.filter((x) => isPaidResultUnseen(x.v, x.p) && afterCut(x)).length,
    n_paid_result_unseen: rows.filter((x) => isPaidResultUnseen(x.v, x.p)).length,
    // 公開面は ISO8601 UTC（::text の "2026-09-16 00:00:10.94+00" をそのまま出さない）。
    latest_counted: latest ? { at: toIsoUtc(latest.p.attemptedAt) ?? latest.p.attemptedAt, delivered: latest.v.delivered } : null,
    last_delivered_at: lastDeliveredAt,
    last_signed_attempt_at: toIsoUtc(newer(rows[0]?.p.attemptedAt ?? null, input.lastSignedAttemptAt ?? null)),
    awaiting_confirmation_in_window: awaiting.in_window,
    awaiting_confirmation_since_last_delivery: awaiting.since_last_delivery,
    newest_awaiting_confirmation_at: awaiting.newest_at,
  };
}

/**
 * L0 が unverified のとき、なぜ測れていないか（2026-09-29 再監査・判定の理由コード）。
 *
 * biosfera …/public-holidays は /decision が BLOCK なのに、reason_codes は `l0_unverified` だけで、
 * 何が測れなかったのか（直近のプローブが TLS で届かなかった）が本文から読めなかった。/sellers は
 * 同じ売り手に「Nothing for you to fix」（L1 の vet402 側の失敗について）と出しており、BLOCK の
 * 理由を探す手掛かりが無かった。判定は変えず、原因を下位コードとして足すための材料を返す。
 *
 *   not_probed   まだ 1 度もプローブしていない
 *   no_recent_probe  窓（30 日）の中に 1 本も無いが、窓より前にプローブがある（2026-11-02）
 *   single_fail  直近は fail だが公開ゲート（連続 fail 本数）に届いていない
 *   <reason>     直近のプローブ自体が unverified で、その記録された理由（tls / unsafe_target /
 *                path_template / request_shape / rate_limited …）。記録が無ければ unrecorded
 *
 * 公開判定が unverified でなければ null。語は [a-z0-9_] に丸める（reason code に混ぜるため）。
 */
export function l0UnverifiedCauseOf(
  probesNewestFirst: readonly ProbeInput[],
  verdictsBeforeWindow: readonly string[] = [],
  hasProbeBeforeWindow: boolean = false,
): string | null {
  if (l0StatusOf(probesNewestFirst, verdictsBeforeWindow) !== "unverified") return null;
  const latest = probesNewestFirst[0];
  if (!latest) return hasProbeBeforeWindow ? "no_recent_probe" : "not_probed";
  if (latest.verdict === "fail") return "single_fail";
  const reason = (latest.failReason ?? "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return reason === "" ? "unrecorded" : reason.slice(0, 40);
}

export type AssembleSellerFactsOpts = {
  l1Timeline?: L1Timeline;
  /** 2026-11-13: conform かつ必須キー 0（l2_conform_no_required_keys 用）。 */
  out?: {
    l2ConformNoRequiredKeys?: boolean;
    l2ConformBinaryMedia?: boolean;
    /** 2026-12-30.1: 欠けたキーが 402 の見本にあるだけ（l2_example_mismatch 用）。 */
    l2ExampleMismatch?: boolean;
    l2FromSibling?: boolean;
    l2SourceDelivery?: PurchaseInput | null;
    l0FromSibling?: boolean;
    l0SiblingEndpointId?: string | null;
  };
};

export function assembleSellerFacts(input: SellerFactsInput, opts?: AssembleSellerFactsOpts): SellerFacts {
  const { purchases } = input;
  const l0Pick = pickL0Probes(input);
  const probes = l0Pick.probes;
  const latestProbe = probes[0] ?? null;
  const l0Status = l0StatusOf(probes, l0Pick.l0VerdictsBeforeWindow);

  // inconclusive: 決済は確定したが有料応答が 4xx——我々のリクエストの形（POST に `{}`・
  // API キー無し）で説明がつく行。判定は `@/lib/observatory/delivery` の 1 定義に従う
  // （/purchases の inconclusiveCount・/observatory/state と同じ述語）。
  //
  // 2026-09-02 までは「n_attempts に数えない（probe_error）」だったが、同じ行を
  // /purchases は attempt / settled として数えていた。api.exa.ai は purchases 10/10/
  // inconclusive 10 なのに facts 0/0 で `/decision` が `l1_not_attempted`——
  // 「金が 10 回動いた」相手を「未試行」と公開していた（2026-09-08 本番実測）。
  // 以後 n_attempts / n_settled は purchases と同じ集合（inconclusive を含む）で数え、
  // 売り手の不履行として読まない役目は rules.ts の conclusive（n_attempts −
  // n_inconclusive）が持つ。F-1（2026-08-26）型の冤罪はそちらで防ぐ。
  //
  // 2026-09-17（Issue #29）: 保留は settled の中だけではない。決済レシートが返らずに
  // 4xx（402 以外）で断られた settle_failed と、我々の資金切れ期間の 402・5xx も保留に入る
  // （delivery.ts の heldReasonOf が正典）。n_inconclusive は署名した試行全体から数え、
  // n_settled に入るのはそのうち settled のものだけ。
  const decl: PurchaseDecl = {
    method: input.method ?? null,
    declaredSchema: input.declaredSchema,
    declaredInput: input.declaredInput ?? null,
  };
  const now = Date.now();
  const signed = purchases.filter((p) => SIGNED_STATUSES.has(p.status));
  const settled = signed.filter((p) => p.status === "settled");
  const inconclusive = signed.filter((p) => purchaseHeldAsInconclusive(p, decl, now));

  const conclusiveSettled = settled.filter((p) => !purchaseHeldAsInconclusive(p, decl, now));
  // 配達の述語は delivery.ts isDelivered の 1 つ（settled・2xx（202 を除く）・本文が空でない）。/sellers と同じ。
  const delivered = conclusiveSettled.filter((p) => isDelivered(p));
  const l1Counts = opts?.l1Timeline
    ? l1CountsUsingTimeline(purchases, input, opts.l1Timeline)
    : l1CountsOf(purchases, input);
  // 遅延は結論のある settled だけで測る（4xx の往復は配達の遅延ではない）。
  const latencies = conclusiveSettled
    .map((p) => p.latencyMs)
    .filter((v): v is number => typeof v === "number")
    .sort((a, b) => a - b);
  // 最新の決済レシート。inconclusive でも金は動いており、レシートは在る。
  const lastSettled = settled[0] ?? null;

  const catalogNonNull = input.declaredSchema !== null && input.declaredSchema !== undefined;
  const catalogHasOutput = catalogDeclaresOutput(input.declaredSchema);
  // 2026-09-29 監査 7 周目（高 1）: 出力を宣言している出品は not_checked から始める。宣言の本体だけあって出力を宣言していなければ undeclared。
  let l2Status: L2Status = catalogHasOutput ? "not_checked" : "undeclared";
  let l2ObservedAt: string | null = null;
  let l2Detail: PurchaseInput["l2Detail"] = null;
  let l2ConformNoRequiredKeys = false;
  let l2ConformBinaryMedia = false;
  let l2FromSibling = false;
  let staleMismatchOverride = false;
  const ownL2Row =
    delivered.find((p) => isOwnListingPurchase(p) && isL2ReadableDelivery(p)) ?? input.lastDeliveryOutsideWindow ?? null;
  let l2Pick = pickL2Delivery(input, ownL2Row);
  let lastDelivered = l2Pick?.delivery ?? null;
  if (lastDelivered && !l2Pick?.fromSibling && ownL2Row && lastDelivered === ownL2Row) {
    const newer = findStaleMismatchL2Override(input, lastDelivered);
    if (newer) {
      lastDelivered = newer;
      staleMismatchOverride = true;
      l2Pick = { delivery: newer, fromSibling: isSiblingL2FallbackCandidate(newer), staleMismatchOverride: true };
    }
  }
  if (l2Pick?.fromSibling) l2FromSibling = true;
  if (lastDelivered) {
    const purchaseDecl = purchaseDeclaresOutput(lastDelivered.l2Detail);
    const binaryBacked =
      binaryNoDeclarationReadsAsMatch(lastDelivered, l2ReadingContextOf(lastDelivered), input.declaredSchema) ||
      Boolean(lastDelivered.l2Detail && "binary" in lastDelivered.l2Detail && lastDelivered.l2Detail.binary);
    if (catalogNonNull || purchaseDecl || binaryBacked) {
      if (catalogNonNull) {
        l2ObservedAt = toIsoUtc(lastDelivered.attemptedAt);
      }
      const l2Reading = l2ReadingForPurchase(lastDelivered, input.declaredSchema);
      const legacyL2 = legacyL2SchemaOf({
        l2Schema: lastDelivered.l2Schema,
        l2Reason: lastDelivered.l2Detail?.reason,
        missing: lastDelivered.l2Detail?.missing,
        bodyHead: lastDelivered.bodyHead,
        contentType: lastDelivered.contentType,
        declaredSchema: input.declaredSchema,
      });
      if (l2Reading === "match") l2Status = "conform";
      else if (l2Reading === "mismatch") l2Status = "mismatch";
      else if (!catalogHasOutput && purchaseDecl && l2Reading === "not_checked") {
        l2Status = "not_checked";
        l2ObservedAt = toIsoUtc(lastDelivered.attemptedAt);
      }
      if (
        l2Reading === "match" &&
        (binaryNoDeclarationReadsAsMatch(lastDelivered, l2ReadingContextOf(lastDelivered), input.declaredSchema) ||
          (lastDelivered.l2Detail && "binary" in lastDelivered.l2Detail && lastDelivered.l2Detail.binary))
      ) {
        l2ConformBinaryMedia = true;
        if (!l2ObservedAt) l2ObservedAt = toIsoUtc(lastDelivered.attemptedAt);
      }
      if (l2Reading === "match") {
        // 先頭バイトの照合は JSON のキーを見ていないので、「必須キー 0」の理由は付けない。
        if (l2ConformBinaryMedia) {
          l2ConformNoRequiredKeys = false;
        } else if (l2FromSibling) {
          const sibSchema =
            (lastDelivered.endpointId && input.siblingDeclaredSchemaByEndpointId
              ? input.siblingDeclaredSchemaByEndpointId[lastDelivered.endpointId]
              : null) ?? null;
          // 照合は兄弟の購入の時に行ったので、必須の欄を見たかは兄弟の目録で決まる（この出品の目録ではない）。
          l2ConformNoRequiredKeys =
            l2RequiredKeysOf({ l2Detail: lastDelivered.l2Detail, l2Reading: "match" }, sibSchema) === "none";
        } else {
          l2ConformNoRequiredKeys =
            l2RequiredKeysOf({ l2Detail: lastDelivered.l2Detail, l2Reading: "match" }, input.declaredSchema) === "none";
        }
        if (!catalogNonNull && purchaseDecl) {
          l2ObservedAt = toIsoUtc(lastDelivered.attemptedAt);
        }
      } else if (l2Reading === "mismatch" && !catalogNonNull && purchaseDecl) {
        l2ObservedAt = toIsoUtc(lastDelivered.attemptedAt);
      }
      l2Detail = lastDelivered.l2Detail
        ? { ...lastDelivered.l2Detail, missing: legacyL2.missing ?? lastDelivered.l2Detail.missing }
        : null;
    }
  }
  const sha256 = (v: string) => createHash("sha256").update(v, "utf8").digest("hex");
  let declarationHash: string | null = null;
  if (catalogNonNull && input.declaredSchema !== null && input.declaredSchema !== undefined && !l2FromSibling) {
    declarationHash = sha256(JSON.stringify(input.declaredSchema));
  } else if (
    (l2Status === "conform" || l2Status === "mismatch" || (l2Status === "not_checked" && !catalogHasOutput)) &&
    l2Detail?.declarationHash
  ) {
    declarationHash = l2Detail.declarationHash;
  }
  // §6.3: response_hash は conform でも出す。diff_hash / missing_keys は mismatch のときだけ。
  // 詳細の無い旧行はハッシュを捏造しない（null）。
  const responseHash = (l2Status === "conform" || l2Status === "mismatch") && l2Detail ? l2Detail.responseHash : null;
  const missingKeys = l2Status === "mismatch" && l2Detail ? [...l2Detail.missing].sort() : null;
  const diffHash =
    l2Status === "mismatch" && l2Detail
      ? sha256(JSON.stringify({ declaration_hash: declarationHash, response_hash: l2Detail.responseHash, missing: missingKeys }))
      : null;

  const within = (days: number) => {
    const cutoff = Date.now() - days * 86_400_000;
    return probes.filter((p) => Date.parse(p.probedAt) >= cutoff);
  };
  const availability = (list: ProbeInput[]) => (list.length === 0 ? null : list.filter((p) => p.verdict === "pass").length / list.length);

  const { raw, real, test, uniquePayersReal } = input.settlements30d;
  const measurement = input.settlements30d.measurement ?? 0;
  // test（vet402 自身）と measurement（公開一覧の他社）は wash ではない。分母に入れると、
  // 測定の支払いが多い店が wash_dominated になる。どちらも開示したうえで外す。
  const thirdPartyRaw = Math.max(0, raw - test - measurement);
  const facts: SellerFacts = {
    l0: {
      status: l0Status,
      // 2026-11-02（監査 M10）: 公開は format: date-time。Postgres の ::text をそのまま出さない。
      observed_at: toIsoUtc(latestProbe?.probedAt),
      dialect: latestProbe && latestProbe.dialect && DIALECTS.has(latestProbe.dialect) ? (latestProbe.dialect as Dialect) : null,
      fail_reason: l0Status === "fail" ? (latestProbe?.failReason ?? null) : null,
    },
    l1: {
      n_delivered: l1Counts.delivered,
      n_settled: settled.length,
      n_attempts: l1Counts.paid_attempts,
      n_inconclusive: inconclusive.length,
      n_probe_error: inconclusive.length,
      p50_ms: percentile(latencies, 50),
      p95_ms: percentile(latencies, 95),
      last_purchase_id:
        lastSettled && lastSettled.txHash && lastSettled.network
          ? toPurchaseId(toCaip2(lastSettled.network) ?? lastSettled.network, lastSettled.txHash)
          : null,
      observed_at: toIsoUtc(signed[0]?.attemptedAt),
      last_attempt_at: input.lastAttemptAt,
    },
    l2: {
      status: l2Status,
      declaration_hash: declarationHash,
      response_hash: responseHash,
      diff_hash: diffHash,
      missing_keys: missingKeys,
      observed_at: l2ObservedAt,
    },
    availability_7d: availability(within(7)),
    availability_30d: availability(within(30)),
    offer_stability: offerStabilityOf(probes),
    payees: input.payees,
    settlement_30d_real: real,
    settlement_30d_raw: raw,
    settlement_30d_test: test,
    settlement_30d_measurement: measurement,
    unique_payers_30d_real: uniquePayersReal,
    wash_dominated: thirdPartyRaw >= WASH_DOMINATED_MIN_RAW && real <= thirdPartyRaw * WASH_DOMINATED_REAL_SHARE,
    ...(input.demandShapeRows !== undefined
      ? { demand_shape: demandShapeOf(input.demandShapeRows, test, 30) }
      : {}),
  };
  if (opts?.out) {
    opts.out.l2ConformNoRequiredKeys = l2ConformNoRequiredKeys;
    opts.out.l2ConformBinaryMedia = l2ConformBinaryMedia;
    // 不一致を読むのはこの出品自身の配達だけ（兄弟は match のときだけ読む・pickL2Delivery）なので、目録もこの出品の物でよい。
    opts.out.l2ExampleMismatch = missingKeysOnlyInExample(l2Detail, missingKeys, input.declaredSchema, lastDelivered?.live402Output);
    opts.out.l2FromSibling = l2FromSibling;
    opts.out.l2SourceDelivery = l2FromSibling || staleMismatchOverride ? lastDelivered : null;
    opts.out.l0FromSibling = l0Pick.fromSibling;
    opts.out.l0SiblingEndpointId = l0Pick.siblingEndpointId;
  }
  return facts;
}

/**
 * L2 の evidence（§6.3 / 2026-09-02 監査 P1-11）。conform / mismatch のときだけ。
 * 宣言・応答・差分のハッシュを載せる——第三者が同じ宣言・同じ本文から再計算できる。
 */
export function l2EvidenceOf(
  facts: SellerFacts,
  observatoryId: string,
  l2ContentType?: string | null,
  /** 2026-11-02.2: L2 を決めた購入の ID（l2PurchaseIdOf）。省略時は facts.l1.last_purchase_id（窓の中の最新の settled）。 */
  l2PurchaseId?: string | null,
): Evidence | null {
  if (facts.l2.status !== "conform" && facts.l2.status !== "mismatch") return null;
  // 2026-09-29.3（監査 6 周目）: mismatch のときは、記録してある不一致の中身を出す。欠けたキーの名前があれば
  // missing_keys、無ければ unexplained（何が違ったかを示せない＝判定は WARN・l2_mismatch_unexplained）。
  const mismatch =
    facts.l2.status === "mismatch"
      ? {
          mismatch_kind: (Array.isArray(facts.l2.missing_keys) && facts.l2.missing_keys.length > 0 ? "missing_keys" : "unexplained") as
            | "missing_keys"
            | "unexplained",
          ...(l2ContentType !== undefined ? { content_type: l2ContentType } : {}),
        }
      : {};
  const purchaseId = l2PurchaseId === undefined ? facts.l1.last_purchase_id : l2PurchaseId;
  return {
    level: "L2",
    source: "vet402",
    ...(purchaseId ? { purchase_id: purchaseId } : {}),
    url: `https://vet402.com/observatory/e/${observatoryId}`,
    declaration_hash: facts.l2.declaration_hash,
    response_hash: facts.l2.response_hash,
    diff_hash: facts.l2.diff_hash,
    missing_keys: facts.l2.missing_keys,
    ...mismatch,
  };
}

/**
 * 2026-09-29.3: facts.l2 を決めた応答（最後の配達。窓の中に無ければ全履歴の最後の 1 行）の Content-Type。
 * L2 が undeclared なら undefined（evidence に載せない）、記録が無ければ null。assembleSellerFacts と同じ述語で選ぶ。
 */
export function l2ContentTypeOf(
  purchases: readonly PurchaseInput[],
  facts: SellerFacts,
  lastDeliveryOutsideWindow?: PurchaseInput | null,
  l2SourceDelivery?: PurchaseInput | null,
): string | null | undefined {
  if (facts.l2.status !== "conform" && facts.l2.status !== "mismatch") return undefined;
  const d = l2SourceDelivery ?? latestDeliveredInWindow(purchases) ?? lastDeliveryOutsideWindow ?? null;
  return d?.contentType ?? null;
}

/** 2026-11-02.2: facts.l2 を決めた購入の ID（facts.l1.last_purchase_id と同じ形）。tx の無い行・配達が無ければ null。 */
export function l2PurchaseIdOf(
  purchases: readonly PurchaseInput[],
  lastDeliveryOutsideWindow?: PurchaseInput | null,
  l2SourceDelivery?: PurchaseInput | null,
): string | null {
  const d = l2SourceDelivery ?? latestDeliveredInWindow(purchases) ?? lastDeliveryOutsideWindow ?? null;
  return d?.txHash && d.network ? toPurchaseId(toCaip2(d.network) ?? d.network, d.txHash) : null;
}

export type SellerFactsLoaded = {
  facts: SellerFacts;
  /**
   * 最終試行の行（全履歴・status を問わない）。`at` は facts.l1.last_attempt_at と
   * 同じ値で、`status` は公開面には出さず `not_attempted_reason` の判別だけに使う
   * （生の status をそのまま出すと、我々の内部語彙が売り手の記録として読まれる）。
   */
  lastAttempt: { at: string | null; status: string | null };
  /** 2026-09-29: 判定へ渡す「売り手の不履行として数えない」試行（l1NotCountedOf）。公開の facts には載せない。 */
  l1NotCounted?: L1NotCounted;
  /**
   * 2026-09-29: L0 が unverified の原因（l0UnverifiedCauseOf）。判定の下位コードに使い、2026-09-29.2 からは
   * single_fail（公開ゲート未満の 1 回の fail）を BLOCK でなく WARN に読む材料にもなる。
   */
  l0UnverifiedCause?: string | null;
  /** 2026-09-29.2: 判定へ渡す窓の中の並び（l1TimelineOf）。応答の l1_basis の材料。 */
  l1Timeline?: L1Timeline;
  /** 2026-09-29 監査 5 周目: 最後に配達を確かめた購入の条件（応答の verified_terms）。無ければ null。 */
  verifiedTerms?: VerifiedTerms | null;
  /** 2026-12-30: 網ごとの、最後に届いた購入（新しい順）。公開の答えには出さない。 */
  termsByNetwork?: NetworkTerms[];
  /** 2026-11-22: 配達を確かめた受取先を網ごとに（応答の verified_pay_to_by_network・verifiedPayToByNetworkOf）。無ければ []。 */
  verifiedPayToByNetwork?: VerifiedPayTo[];
  /** 2026-09-29.3: L2 を決めた応答の Content-Type（l2ContentTypeOf）。L2 の evidence の content_type。 */
  l2ContentType?: string | null;
  /** 2026-11-02.2: L2 を決めた購入の ID（l2PurchaseIdOf）。L2 の evidence の purchase_id。 */
  l2PurchaseId?: string | null;
  /**
   * 2026-12-16: 根拠が兄弟行の購入を指すときの、その行の id（判定の includeSiblingPurchases のときだけ立つ）。
   * verifiedTerms は verified_terms の購入、lastPurchase は facts.l1.last_purchase_id の購入。この出品自身の購入なら null。
   */
  siblingEvidenceEndpointIds?: { verifiedTerms: string | null; lastPurchase: string | null; l2: string | null };
  /** 2026-11-13: conform かつ必須キー 0 の宣言（判定の l2_conform_no_required_keys）。公開 facts には載せない。 */
  l2ConformNoRequiredKeys?: boolean;
  l2ConformBinaryMedia?: boolean;
  /** 2026-12-30.1: 欠けたキーが 402 の見本にあるだけ（判定の l2_example_mismatch）。公開 facts には載せない。 */
  l2ExampleMismatch?: boolean;
  /** 2026-11-30: L0 の連続 pass で payTo が変わったときの信号（判定へ渡す）。 */
  paytoChange?: PaytoChangeSignals;
  /** 2026-12-06 (SAFE_PAY A2): sha256 of the declared input shape (alternatives/input-shape.ts). null without a readable input. */
  inputShapeHash?: string | null;
  /** 2026-12-24.2: L0 を兄弟のプローブから読んだ（判定の includeSiblingPurchases のときだけ）。 */
  l0FromSibling?: boolean;
  l0SiblingEndpointId?: string | null;
  /** 同じ payTo・価格の別 URL 掲載があるか。null は分からない。公開の件数欄の可否にだけ使う。 */
  sharedListingPayee?: SharedListingPayeeRead;
  endpoint: {
    id: string;
    resourceId: string | null;
    endpointHash: string | null;
    canonicalUrl: string;
    method: string;
    payTo: string | null;
    network: string | null;
    payeeId: string | null;
  };
};

/** Tempo（MPP）の CAIP-2。mpp-payer（支払いの依存）を判定の読み手へ持ち込まないため、値だけ置く。 */
const TEMPO_MAINNET_NETWORK = "eip155:4217";

/** 台帳の 1 行 → VerifiedTerms。欠けた列・読めない額は null（照合の材料を作らない）。純関数。 */
export function verifiedTermsOf(r: Record<string, unknown> | null): VerifiedTerms | null {
  if (!r) return null;
  const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
  const tx = str(r.tx_hash);
  const payTo = str(r.pay_to);
  const asset = str(r.asset);
  const amount = str(r.amount_units);
  const network = str(r.network);
  const at = toIsoUtc(str(r.attempted_at));
  if (!payTo || !asset || !amount || !/^[0-9]+$/.test(amount) || !network || !at) return null;
  // 2026-09-29 独立レビュー: XRPL の資産は台帳に通貨コードしか無く発行者が入らないので、偽の RLUSD と
  // 区別できない条件を「確かめた条件」として返さない（発行者を記録するまで null）。
  if (/^xrpl:/i.test(toCaip2(network) ?? network)) return null;
  const mpp = r.is_mpp === true || r.is_mpp === "t" || r.is_mpp === "true";
  return {
    // facts.l1.last_purchase_id と同じ形（CAIP-2:tx）。tx の無い行は null。
    purchase_id: tx ? toPurchaseId(toCaip2(network) ?? network, tx) : null,
    pay_to: /^0x/i.test(payTo) ? payTo.toLowerCase() : payTo,
    // Tempo 等の台帳は 0x の資産アドレスに大文字小文字が混じる。受取先と同じく小文字にそろえる。
    asset: /^0x/i.test(asset) ? asset.toLowerCase() : asset,
    amount,
    decimals: 6,
    network: toCaip2(network) ?? network,
    scheme: mpp ? "charge" : "exact",
    protocol: mpp ? "mpp" : "x402",
    verified_at: at,
  };
}

/** verified_pay_to_by_network の上限（応答の大きさを抑える）。 */
export const VERIFIED_PAY_TO_MAX = 10;
/** SQL で読む行の上限。XRPL の除外と、網の表記ゆれ（CAIP-2 へ寄せた後の重複）を落としても上限まで残るよう多めに読む。 */
const VERIFIED_PAY_TO_SQL_LIMIT = VERIFIED_PAY_TO_MAX * 2;

/**
 * 台帳の行（配達を確かめた購入・(network, pay_to) ごとの最新）→ VerifiedPayTo[]。純関数。
 * verifiedTermsOf と同じ読み方: network は CAIP-2、EVM の受取先は小文字、欠けた列は捨てる、XRPL は載せない。
 * 寄せた後に同じ (network, pay_to) が残れば最新の 1 行だけ。新しい順で最大 VERIFIED_PAY_TO_MAX 件。
 */
export function verifiedPayToByNetworkOf(
  rows: readonly Record<string, unknown>[],
  max = VERIFIED_PAY_TO_MAX,
): VerifiedPayTo[] {
  const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
  const byKey = new Map<string, VerifiedPayTo>();
  // The purchase id settles rows with the same delivery time. It stays out of the answer, and no chain name decides.
  const idOf = new Map<VerifiedPayTo, string>();
  for (const r of rows) {
    const rawNetwork = str(r.network);
    const rawPayTo = str(r.pay_to);
    const at = toIsoUtc(str(r.attempted_at));
    if (!rawNetwork || !rawPayTo || !at) continue;
    const network = toCaip2(rawNetwork) ?? rawNetwork;
    // verifiedTermsOf と同じ理由（XRPL の資産は発行者が台帳に無い）で、XRPL の受取先も「確かめた」として返さない。
    if (/^xrpl:/i.test(network)) continue;
    const payTo = /^0x/i.test(rawPayTo) ? rawPayTo.toLowerCase() : rawPayTo;
    const tx = str(r.tx_hash);
    const row: VerifiedPayTo = {
      network,
      pay_to: payTo,
      purchase_id: tx ? toPurchaseId(network, tx) : null,
      verified_at: at,
    };
    const key = `${network}\u0000${payTo}`;
    idOf.set(row, str(r.purchase_row_id) ?? "");
    const prev = byKey.get(key);
    if (!prev || Date.parse(row.verified_at) > Date.parse(prev.verified_at)) byKey.set(key, row);
  }
  return [...byKey.values()]
    .sort((a, b) => {
      const ta = Date.parse(a.verified_at);
      const tb = Date.parse(b.verified_at);
      const fa = Number.isFinite(ta) ? ta : 0;
      const fb = Number.isFinite(tb) ? tb : 0;
      if (fb !== fa) return fb - fa;
      return (idOf.get(b) ?? "").localeCompare(idOf.get(a) ?? "") || a.pay_to.localeCompare(b.pay_to);
    })
    .slice(0, max);
}

/**
 * 2026-12-16: 購入を読む兄弟の上限。本番の同じ resource_id の行は多くて数行。超えたときは最新の購入が新しい行から選ぶ。
 */
const PURCHASE_SIBLING_LIMIT = 50;

/**
 * 2026-12-16: 判定が読む兄弟行の購入は「良い方の材料」だけ。この出品自身の行は全部残し、兄弟の行（siblingListing）は
 * 配達（rowViewOf の delivered・/sellers と同じ分類）だけを残す。兄弟の失敗・払ったのに届かなかった・決済が未確定・
 * 結果を見届けていない・売り手の側の失敗（確定）は数えない。兄弟は判定を悪くせず、主行の失敗も消さない
 * （区切りは l1TimelineOf が主行の配達だけで決める）。純関数。
 */
export function siblingDeliveriesOnly(
  purchases: readonly PurchaseInput[],
  endpoint: { method: string | null; declaredSchema: unknown; declaredInput?: unknown },
  now: number = Date.now(),
): PurchaseInput[] {
  return purchases.filter(
    (p) => p.siblingListing !== true || p.exampleQuerySibling === true || rowViewOf(p, endpoint, now).delivered,
  );
}

/**
 * 2026-12-16: 根拠（verified_terms・facts.l1.last_purchase_id）が兄弟行の購入を指すとき、その行の id。
 * 自分の購入・読めないときは null（根拠の URL はこの出品のまま）。
 */
function siblingEvidenceEndpointIdsOf(
  ownId: string,
  verifiedTermsRow: Record<string, unknown> | null,
  purchases: readonly PurchaseInput[],
  lastPurchaseId: string | null,
  l2SourceDelivery: PurchaseInput | null | undefined,
): { verifiedTerms: string | null; lastPurchase: string | null; l2: string | null } {
  const vt = typeof verifiedTermsRow?.endpoint_id === "string" ? verifiedTermsRow.endpoint_id : null;
  const tx = lastPurchaseId ? lastPurchaseId.slice(lastPurchaseId.lastIndexOf(":") + 1) : null;
  const last = tx ? purchases.find((p) => p.siblingListing === true && p.txHash?.toLowerCase() === tx.toLowerCase()) : undefined;
  const l2Ep =
    l2SourceDelivery &&
    l2SourceDelivery.siblingListing === true &&
    l2SourceDelivery.endpointId &&
    l2SourceDelivery.endpointId !== ownId
      ? l2SourceDelivery.endpointId
      : null;
  return {
    verifiedTerms: vt !== null && vt !== ownId ? vt : null,
    lastPurchase: last?.endpointId ?? null,
    l2: l2Ep,
  };
}

/** 兄弟を外した読み直し（1件）では必ず false になり、読み直しは1回で止まる。 */
export function shouldReloadSellerFactsWithoutSiblings(sides: unknown, purchaseEndpointCount: number): boolean {
  return sides === null && purchaseEndpointCount > 1;
}

export function sellerFactsFallbackOpts(opts: LoadSellerFactsOptions | undefined): LoadSellerFactsOptions {
  return { ...(opts ?? {}), includeSiblingPurchases: false };
}

export type LoadSellerFactsOptions = {
  /**
   * 2026-12-16: 判定（decide.ts）だけが true にする。同じ resource_id で pay_to・network が同じ兄弟行の購入も
   * L1 に数える。facts の API・トップの例は既定の false（その行だけ・記録頁と同じ数）。
   * L2 は既定 false（この行だけ）。true のとき、自身の届いた行が 1 つも無いときだけ兄弟の match を読む（2026-12-24）。
   */
  includeSiblingPurchases?: boolean;
  /** 判定の時刻（catalogSibling 影・bodyHead 読み直しの版の門）。省略時は兄弟 shadow を使わない。 */
  decisionAt?: Date;
};

/**
 * endpoint uuid から 30 日分の事実を組む。無ければ null。
 *
 * includeSiblingPurchases（判定だけ）のとき、購入（x402_l1_purchases）は、この出品と、同じ resource_id で
 * pay_to と network が同じ兄弟行の購入をまとめて L1 に読む（2026-12-16）。買い直し（observatory/seller-retest.ts の ensureSellerRetestEndpoint が作る seller_retest_request 行）や
 * 別の取り込み口（pay_skills・vet402_evm_lane など）の行に付いた購入を、主行の判定が見落として
 * l1_not_attempted / l1_stale の誤った WARN を出していた（本番 39 件）。pay_to が違う兄弟は別の売り手の配達なので
 * 混ぜない。EVM（0x）の pay_to は大小を区別しない（取り込み口でチェックサム表記と小文字が混ざる）。network は
 * 文字列の一致。resource_id・pay_to・network のどれかが無い出品は自分だけを読む。盲検（publicPurchaseVisible）は
 * 今までどおり。L0（プローブ）は includeSiblingPurchases のときだけ兄弟のプローブを読み、それ以外は出品ごとのまま。
 * 決済の窓（settlements）は出品ごとのまま。L2 は、自身の届いた行が 1 つも無いとき（2026-12-24.1・pickL2Delivery）と、自身の最新が欠けたキーの無い
 * 不一致で、それより新しい最新の購入がバイナリの合格のとき（2026-12-24.3・findStaleMismatchL2Override）だけ兄弟を読む。
 */
async function loadL0ProbeMaterialForEndpoint(
  db: NonNullable<ReturnType<typeof getDb>>,
  endpointUuid: string,
): Promise<Omit<L0SiblingProbeMaterial, "endpointId">> {
  const probeRowsRaw = await db.execute(sql`
    SELECT probed_at::text AS probed_at, verdict, dialect, fail_reason, price_consistent, metadata_consistent,
           CASE WHEN verdict = 'pass' AND jsonb_typeof(raw_response_meta->'offered') = 'array' THEN (
             SELECT jsonb_agg(jsonb_build_object('payTo', o->>'payTo', 'network', o->>'network'))
             FROM jsonb_array_elements(raw_response_meta->'offered') o
           ) END AS offered_min
    FROM x402_l0_probes WHERE endpoint_id = ${endpointUuid}::uuid AND probed_at > now() - interval '30 days'
    ORDER BY probed_at DESC, id DESC LIMIT 200
  `);
  const probes = rowsOf<Record<string, unknown>>(probeRowsRaw).map<ProbeInput & { rawMeta?: unknown }>((r) => ({
    probedAt: String(r.probed_at),
    verdict: String(r.verdict),
    dialect: r.dialect === null ? null : String(r.dialect),
    failReason: r.fail_reason === null ? null : String(r.fail_reason),
    priceAmount: r.price_consistent === false ? "changed" : "declared",
    priceAsset: null,
    payTo: r.metadata_consistent === false ? "changed" : "declared",
    rawMeta: r.offered_min ? { offered: r.offered_min } : undefined,
  }));
  const l0VerdictsNeeded = l0VerdictsNeededBeforeWindow(probes);
  let l0VerdictsBeforeWindow: string[] = [];
  let l0HasProbeBeforeWindow = false;
  if (l0VerdictsNeeded > 0 || probes.length === 0) {
    const [beforeWindow, hasBefore] = await Promise.all([
      l0VerdictsNeeded === 0
        ? Promise.resolve([] as string[])
        : db
            .execute(sql`
              SELECT verdict
              FROM x402_l0_probes
              WHERE endpoint_id = ${endpointUuid}::uuid AND probed_at < ${probes[probes.length - 1]!.probedAt}::timestamptz
              ORDER BY probed_at DESC, id DESC LIMIT ${l0VerdictsNeeded}
            `)
            .then((raw) => rowsOf<{ verdict: string }>(raw).map((r) => String(r.verdict))),
      probes.length === 0
        ? db
            .execute(sql`
              SELECT 1 AS hit FROM x402_l0_probes
              WHERE endpoint_id = ${endpointUuid}::uuid AND probed_at <= now() - interval '30 days'
              LIMIT 1
            `)
            .then((raw) => rowsOf(raw).length > 0)
        : Promise.resolve(false),
    ]);
    l0VerdictsBeforeWindow = beforeWindow;
    l0HasProbeBeforeWindow = hasBefore;
  }
  return { probes, l0VerdictsBeforeWindow, l0HasProbeBeforeWindow };
}

export async function loadSellerFacts(endpointUuid: string, opts: LoadSellerFactsOptions = {}): Promise<SellerFactsLoaded | null> {
  const db = getDb();
  if (!db) return null;
  const eps = rowsOf<{
    id: string;
    resource_id: string | null;
    endpoint_hash: string | null;
    canonical_url: string;
    method: string;
    pay_to: string | null;
    network: string | null;
    payee_id: string | null;
    declared_schema: unknown | null;
    raw_method: string | null;
    declared_input: unknown | null;
    listing_status: string | null;
    purchase_endpoint_ids: string[] | null;
    cross_network_purchase_endpoint_ids: string[] | null;
    retest_example_candidates: unknown;
    resource_key: string | null;
    source: string | null;
  }>(
    await db.execute(sql`
      SELECT id::text AS id, resource_id, endpoint_hash, coalesce(canonical_url, resource_url) AS canonical_url,
             coalesce(method, 'GET') AS method, pay_to, network, payee_id, declared_schema,
             method AS raw_method, declared_input, status AS listing_status,
             ${opts.includeSiblingPurchases === true ? sql`ARRAY(
               SELECT s.id::text FROM x402_endpoints s
               WHERE s.resource_id = x402_endpoints.resource_id AND s.network = x402_endpoints.network
                 AND (CASE WHEN s.pay_to ~* '^0x' THEN lower(s.pay_to) ELSE s.pay_to END)
                   = (CASE WHEN x402_endpoints.pay_to ~* '^0x' THEN lower(x402_endpoints.pay_to) ELSE x402_endpoints.pay_to END)
               ORDER BY (s.id = x402_endpoints.id) DESC,
                        (SELECT max(pu.attempted_at) FROM x402_l1_purchases pu
                          WHERE pu.endpoint_id = s.id AND pu.attempted_at > now() - interval '30 days'
                            AND ${sql.raw(publicPurchaseVisible("pu"))}) DESC NULLS LAST,
                        s.id
               LIMIT ${PURCHASE_SIBLING_LIMIT}
             ) AS purchase_endpoint_ids
             , ARRAY(
               SELECT s.id::text FROM x402_endpoints s
               WHERE s.resource_id = x402_endpoints.resource_id
                 AND x402_endpoints.resource_id IS NOT NULL
                 AND x402_endpoints.network IS NOT NULL
                 AND x402_endpoints.pay_to IS NOT NULL
                 AND s.id <> x402_endpoints.id
                 AND s.network IS DISTINCT FROM x402_endpoints.network
                 AND EXISTS (
                   SELECT 1 FROM x402_l1_purchases pu
                   WHERE pu.endpoint_id = s.id
                     AND ${crossListingDeliveredVisiblePurchaseSql("pu", sql`x402_endpoints.network`, sql`x402_endpoints.pay_to`)}
                     AND ${sql.raw(publicPurchaseVisible("pu"))}
                 )
               ORDER BY (
                 SELECT max(pu.attempted_at) FROM x402_l1_purchases pu
                 WHERE pu.endpoint_id = s.id
                   AND ${crossListingDeliveredVisiblePurchaseSql("pu", sql`x402_endpoints.network`, sql`x402_endpoints.pay_to`)}
                     AND ${sql.raw(publicPurchaseVisible("pu"))}
               ) DESC NULLS LAST, s.id
               LIMIT ${PURCHASE_SIBLING_LIMIT}
             ) AS cross_network_purchase_endpoint_ids` : sql`NULL::text[] AS purchase_endpoint_ids`}
             ${
               opts.includeSiblingPurchases === true && retestExampleQueryEnabled()
                 ? sql`, (
               SELECT coalesce(
                 (SELECT json_agg(cand.obj) FROM (
                   SELECT json_build_object(
                     'id', s.id::text,
                     'source', s.source,
                     'canonical_url', coalesce(s.canonical_url, s.resource_url),
                     'method', coalesce(s.method, 'GET'),
                     'network', s.network,
                     'pay_to', s.pay_to
                   ) AS obj
                   FROM x402_endpoints s
                   WHERE s.source = ${SELLER_RETEST_REQUEST_SOURCE}
                     AND s.id <> x402_endpoints.id
                     AND s.resource_key = x402_endpoints.resource_key
                     AND (s.resource_id IS DISTINCT FROM x402_endpoints.resource_id)
                     AND lower(coalesce(s.method, 'GET')) = lower(coalesce(x402_endpoints.method, 'GET'))
                     AND s.network = x402_endpoints.network
                     AND (CASE WHEN s.pay_to ~* '^0x' THEN lower(s.pay_to) ELSE s.pay_to END)
                       = (CASE WHEN x402_endpoints.pay_to ~* '^0x' THEN lower(x402_endpoints.pay_to) ELSE x402_endpoints.pay_to END)
                   ORDER BY s.first_seen_at DESC NULLS LAST, s.id DESC
                   LIMIT ${RETEST_EXAMPLE_CANDIDATE_LIMIT + 1}
                 ) cand),
                 '[]'::json
               )
             ) AS retest_example_candidates`
                 : sql``
             }
      FROM x402_endpoints WHERE id = ${endpointUuid}::uuid LIMIT 1
    `),
  );
  const ep = eps[0];
  if (!ep) return null;
  const exampleQuerySiblingIds: string[] = [];
  if (opts.includeSiblingPurchases === true && retestExampleQueryEnabled()) {
    const raw = ep.retest_example_candidates;
    const { candidates: readCandidates, rejected } = coerceRetestExampleCandidates(raw);
    if (rejected) {
      logServerErrorSafe("decision.retest_example_candidates", new Error("unreadable retest_example_candidates"));
    }
    const candidates = takeRetestExampleCandidates(readCandidates);
    const resourceIdSiblingIdSet = new Set(
      (Array.isArray(ep.purchase_endpoint_ids) ? ep.purchase_endpoint_ids : []).filter((id) => id !== ep.id),
    );
    for (const c of candidates) {
      if (!c || typeof c !== "object") continue;
      const row = c as Record<string, unknown>;
      if (typeof row.id !== "string") continue;
      if (resourceIdSiblingIdSet.has(row.id)) continue;
      if (
        retestExampleQueryMatches(
          {
            canonicalUrl: ep.canonical_url,
            method: ep.method,
            network: ep.network,
            payTo: ep.pay_to,
            declaredInput: ep.declared_input,
          },
          {
            source: String(row.source ?? ""),
            canonicalUrl: String(row.canonical_url ?? ""),
            method: row.method === null || row.method === undefined ? null : String(row.method),
            network: row.network === null || row.network === undefined ? null : String(row.network),
            payTo: row.pay_to === null || row.pay_to === undefined ? null : String(row.pay_to),
          },
        )
      ) {
        exampleQuerySiblingIds.push(row.id);
      }
    }
  }
  // 自分は必ず入れる（resource_id 等が無い出品は配列が空）。
  const crossNetworkSiblingIds = Array.isArray(ep.cross_network_purchase_endpoint_ids)
    ? ep.cross_network_purchase_endpoint_ids.filter((id) => id !== ep.id)
    : [];
  const purchaseEndpointIds = [
    ...new Set([
      ep.id,
      ...(Array.isArray(ep.purchase_endpoint_ids) ? ep.purchase_endpoint_ids : []),
      ...crossNetworkSiblingIds,
      ...exampleQuerySiblingIds,
    ]),
  ];
  const exampleQuerySiblingSet = new Set(exampleQuerySiblingIds);
  const resourceIdSiblingIds = (
    Array.isArray(ep.purchase_endpoint_ids) ? ep.purchase_endpoint_ids : []
  ).filter((id) => id !== ep.id && !exampleQuerySiblingSet.has(id));
  const purchaseScope: L1PurchaseEndpointScope = {
    ownEndpointId: ep.id,
    resourceIdSiblingIds,
    crossNetworkSiblingIds,
    exampleQuerySiblingIds,
    listingNetwork: ep.network ?? null,
    listingPayTo: ep.pay_to ?? null,
  };
  const purchaseEp = (alias: string) => {
    if (purchaseEndpointIds.length <= 1) return endpointIdInSql(sql.raw(`${alias}.endpoint_id`), purchaseEndpointIds);
    return purchaseRowEndpointScopeSql(alias, purchaseScope);
  };

  const probeRowsP = db.execute(sql`
    SELECT probed_at::text AS probed_at, verdict, dialect, fail_reason, price_consistent, metadata_consistent,
           -- payTo の変化を見るのに要るのは pass の回の offered の payTo と、その鎖の名前だけ。raw_response_meta 全体は読まない（判定の速さ）。
           CASE WHEN verdict = 'pass' AND jsonb_typeof(raw_response_meta->'offered') = 'array' THEN (
             SELECT jsonb_agg(jsonb_build_object('payTo', o->>'payTo', 'network', o->>'network'))
             FROM jsonb_array_elements(raw_response_meta->'offered') o
           ) END AS offered_min
    FROM x402_l0_probes WHERE endpoint_id = ${endpointUuid}::uuid AND probed_at > now() - interval '30 days'
    ORDER BY probed_at DESC, id DESC LIMIT 200
  `);
  const purchaseRowsP = fetchL1WindowPurchaseRows(db, purchaseEndpointIds, {
    siblingsDeliveredOnlyFor: ep.id,
    siblingsIncludeFailuresIds: exampleQuerySiblingIds,
    exampleQueryListingPayTo: exampleQuerySiblingIds.length > 0 ? ep.pay_to : null,
    resourceIdSiblingIds,
    crossNetworkSiblingIds,
    listingNetwork: ep.network ?? null,
    listingPayTo: ep.pay_to ?? null,
  });
  // 2026-12-22 費用の第2段 P2: 記録頁の判定カードでは、本体が同じ文で読んだ分類（この出品 1 つだけのとき）を使う。
  const prefetchedSides = prefetchedRecordSides(purchaseEndpointIds);
  const sidesP = prefetchedSides
    ? Promise.resolve(prefetchedSides)
    : readRecordSidesForEndpoints(db, purchaseEndpointIds).catch((error) => {
        logServerErrorSafe("decision.seller_view", error);
        return null;
      });
  // 最新の試行（1 行）と signed / delivered の最終時刻を 1 往復で読む（2026-11-28 依頼 W）。
  // 最新の試行は LATERAL の 1 行から attempted_at と status を一緒に取る（同時刻の行が並んでも別々の行から取らない）。
  // 集約は行が無くても 1 行を返すので、試行が無い売り手でも結果は 1 行で、各列が null になる（旧 2 本と同じ値）。
  const lastAttemptSignedP = db.execute(sql`
    SELECT la.attempted_at, la.status, agg.last_signed, agg.last_delivered
    FROM (
      SELECT max(attempted_at) FILTER (WHERE status IN (${sql.raw(SIGNED_STATUS_SQL_LIST)}))::text AS last_signed,
             max(attempted_at) FILTER (WHERE ${sql.raw(DELIVERED_ROW_SQL)})::text AS last_delivered
      FROM x402_l1_purchases WHERE ${purchaseEp("x402_l1_purchases")}
        AND ${sql.raw(publicPurchaseVisible("x402_l1_purchases"))}
    ) agg
    LEFT JOIN LATERAL (
      SELECT attempted_at::text AS attempted_at, status
      FROM x402_l1_purchases WHERE ${purchaseEp("x402_l1_purchases")}
        AND ${sql.raw(publicPurchaseVisible("x402_l1_purchases"))}
      ORDER BY attempted_at DESC, id DESC LIMIT 1
    ) la ON true
  `);
  // 網ごとの最新を、新しい順に。先頭が verified_terms（網を問わない最新）。2026-12-30: 網を指定した問いは、その網の行を使う（network-terms.ts）。
  const verifiedTermsP = db.execute(sql`
    SELECT tx_hash, pay_to, asset, amount_units, network, attempted_at, endpoint_id, is_mpp FROM (
      SELECT DISTINCT ON (network)
             id,
             tx_hash, pay_to, asset, amount_units, network, attempted_at::text AS attempted_at, attempted_at AS attempted_ts,
             endpoint_id::text AS endpoint_id,
             (raw_response_meta->>'protocol' = 'mpp' OR network = ${TEMPO_MAINNET_NETWORK}) AS is_mpp
      FROM x402_l1_purchases
      WHERE ${purchaseEp("x402_l1_purchases")}
        AND ${sql.raw(DELIVERED_ROW_SQL)}
        AND ${sql.raw(publicPurchaseVisible("x402_l1_purchases"))}
        AND pay_to IS NOT NULL AND asset IS NOT NULL AND amount_units IS NOT NULL AND network IS NOT NULL
      ORDER BY network, attempted_at DESC, id DESC
    ) latest
    ORDER BY attempted_ts DESC, id DESC
  `);
  const listedPayToKey = ep.pay_to && /^0x/i.test(ep.pay_to) ? ep.pay_to.toLowerCase() : (ep.pay_to ?? null);
  const verifiedPayToP = db.execute(sql`
    SELECT id::text AS purchase_row_id,
           tx_hash, pay_to, network, attempted_at FROM (
      SELECT DISTINCT ON (network, CASE WHEN pay_to ~* '^0x' THEN lower(pay_to) ELSE pay_to END)
             id,
             tx_hash, pay_to, network, attempted_at::text AS attempted_at, attempted_at AS attempted_ts
      FROM x402_l1_purchases
      WHERE ${purchaseEp("x402_l1_purchases")}
        AND ${sql.raw(DELIVERED_ROW_SQL)}
        AND ${sql.raw(publicPurchaseVisible("x402_l1_purchases"))}
        AND pay_to IS NOT NULL AND network IS NOT NULL
      ORDER BY network, CASE WHEN pay_to ~* '^0x' THEN lower(pay_to) ELSE pay_to END, attempted_at DESC, id DESC
    ) latest
    -- The listed payTo first, so the row limit cannot hide a delivery to it. The answer sorts by time again.
    ORDER BY (CASE WHEN pay_to ~* '^0x' THEN lower(pay_to) ELSE pay_to END) IS NOT DISTINCT FROM ${listedPayToKey}::text DESC,
             (network IN (${ep.network}::text, ${toCaip2(ep.network) ?? ep.network}::text)
               AND row_number() OVER (PARTITION BY network ORDER BY attempted_ts DESC, id DESC) = 1) IS TRUE DESC,
             attempted_ts DESC, id DESC LIMIT ${VERIFIED_PAY_TO_SQL_LIMIT}
  `);
  const settlements30dP = getSettlementWindowData({ endpointId: endpointUuid });
  const sharedListingPayeeP = readSharedListingPayee(db, endpointUuid);

  const [
    probeRowsRaw,
    purchaseRows,
    sides,
    lastAttemptSignedRows,
    verifiedTermsRows,
    verifiedPayToRows,
    settlementWindow,
    sharedListingPayee,
  ] = await Promise.all([
    probeRowsP,
    purchaseRowsP,
    sidesP,
    lastAttemptSignedP,
    verifiedTermsP,
    verifiedPayToP,
    settlements30dP,
    sharedListingPayeeP,
  ]);
  // 2026-12-16: 分類（sides）を読めなかったとき、兄弟行の購入をこの出品の宣言で分類しない。兄弟を合わせずに読み直す
  // （この出品だけで読むのと同じ結果。sides が読めないのは稀で、読み直しはそのときだけ）。
  if (shouldReloadSellerFactsWithoutSiblings(sides, purchaseEndpointIds.length)) {
    return loadSellerFacts(endpointUuid, sellerFactsFallbackOpts(opts));
  }
  const { demandRows: demandShapeRows, ...settlements30d } = settlementWindow;

  const ownProbes = rowsOf<Record<string, unknown>>(probeRowsRaw).map<ProbeInput & { rawMeta?: unknown }>((r) => ({
    probedAt: String(r.probed_at),
    verdict: String(r.verdict),
    dialect: r.dialect === null ? null : String(r.dialect),
    failReason: r.fail_reason === null ? null : String(r.fail_reason),
    priceAmount: r.price_consistent === false ? "changed" : "declared",
    priceAsset: null,
    payTo: r.metadata_consistent === false ? "changed" : "declared",
    rawMeta: r.offered_min ? { offered: r.offered_min } : undefined,
  }));

  const l0VerdictsNeeded = l0VerdictsNeededBeforeWindow(ownProbes);
  let l0VerdictsBeforeWindow: string[] = [];
  let l0HasProbeBeforeWindow = false;
  if (l0VerdictsNeeded > 0 || ownProbes.length === 0) {
    const [beforeWindow, hasBefore] = await Promise.all([
      l0VerdictsNeeded === 0
        ? Promise.resolve([] as string[])
        : db
            .execute(sql`
              SELECT verdict
              FROM x402_l0_probes
              WHERE endpoint_id = ${endpointUuid}::uuid AND probed_at < ${ownProbes[ownProbes.length - 1]!.probedAt}::timestamptz
              ORDER BY probed_at DESC, id DESC LIMIT ${l0VerdictsNeeded}
            `)
            .then((raw) => rowsOf<{ verdict: string }>(raw).map((r) => String(r.verdict))),
      ownProbes.length === 0
        ? db
            .execute(sql`
              SELECT 1 AS hit FROM x402_l0_probes
              WHERE endpoint_id = ${endpointUuid}::uuid AND probed_at <= now() - interval '30 days'
              LIMIT 1
            `)
            .then((raw) => rowsOf(raw).length > 0)
        : Promise.resolve(false),
    ]);
    l0VerdictsBeforeWindow = beforeWindow;
    l0HasProbeBeforeWindow = hasBefore;
  }

  let ownHasAnyL0Probe = ownProbes.length > 0 || l0HasProbeBeforeWindow;
  let siblingL0: L0SiblingProbeMaterial | null = null;
  if (opts.includeSiblingPurchases === true) {
    if (!ownHasAnyL0Probe) {
      const anyOwnRow = rowsOf(
        await db.execute(sql`SELECT 1 AS hit FROM x402_l0_probes WHERE endpoint_id = ${endpointUuid}::uuid LIMIT 1`),
      );
      ownHasAnyL0Probe = anyOwnRow.length > 0;
    }
    if (!ownHasAnyL0Probe) {
      const excl =
        exampleQuerySiblingIds.length > 0
          ? sql`AND NOT (${endpointIdInSql(sql`s.id`, exampleQuerySiblingIds)})`
          : sql``;
      const latestSib = rowsOf<{ endpoint_id: string }>(
        await db.execute(sql`
          SELECT p.endpoint_id::text AS endpoint_id
          FROM x402_l0_probes p
          INNER JOIN x402_endpoints s ON s.id = p.endpoint_id
          INNER JOIN x402_endpoints e ON e.id = ${endpointUuid}::uuid
          WHERE ${siblingL0EndpointMatchSql("e", "s")}
            AND EXISTS (
              SELECT 1 FROM x402_l1_purchases pu
              WHERE pu.endpoint_id = e.id AND pu.attempted_at > now() - interval '30 days'
                AND ${sql.raw(deliveredPredicate("pu"))} AND ${sql.raw(publicPurchaseVisible("pu"))}
            )
          ${excl}
          ORDER BY p.probed_at DESC, p.id DESC
          LIMIT 1
        `),
      )[0];
      if (latestSib?.endpoint_id) {
        const mat = await loadL0ProbeMaterialForEndpoint(db, latestSib.endpoint_id);
        siblingL0 = { ...mat, endpointId: latestSib.endpoint_id };
      }
    }
  }

  // 2026-12-16: 同じ resource_id の兄弟は配達だけ（SQL でも絞っている。分類で配達でないと読めた行もここで外す）。
  // 2026-12-21: 例のクエリの依頼行は失敗も残す。
  const purchases = siblingDeliveriesOnly(
    purchaseRows.map<PurchaseInput>((r) => {
      const input = purchaseInputFromL1WindowRow(r, sides, ep.id);
      if (typeof r.endpoint_id === "string" && exampleQuerySiblingSet.has(r.endpoint_id)) {
        return { ...input, exampleQuerySibling: true };
      }
      return input;
    }),
    { method: ep.raw_method, declaredSchema: ep.declared_schema ?? null, declaredInput: ep.declared_input ?? null },
  );

  const lastAttemptSigned = rowsOf<{
    attempted_at: string | null;
    status: string | null;
    last_signed: string | null;
    last_delivered: string | null;
  }>(lastAttemptSignedRows)[0];
  const lastAttempt = {
    at: toIsoUtc(lastAttemptSigned?.attempted_at ?? null),
    status: lastAttemptSigned?.status ?? null,
  };

  const lastSigned = lastAttemptSigned;
  const verifiedTerms = verifiedTermsOf(rowsOf<Record<string, unknown>>(verifiedTermsRows)[0] ?? null);
  const termsByNetwork = networkTermsOf(rowsOf<Record<string, unknown>>(verifiedTermsRows), (r) => ({
    terms: verifiedTermsOf(r),
    at: toIsoUtc(typeof r.attempted_at === "string" ? r.attempted_at : null),
  }));
  const verifiedPayToByNetwork = verifiedPayToByNetworkOf(rowsOf<Record<string, unknown>>(verifiedPayToRows));

  let verifiedPayeeWallets = new Set<string>();
  // 兄弟の L0 を使う時は、payTo の変化の合図も同じプローブ列から読む（pass だけを借りない）。
  const probes = siblingL0 ? siblingL0.probes : ownProbes;
  // 応答に載せる 10 件で切る前の全部と比べる（前に配達を確かめた受取先へ戻しただけの出品を、変わったと読まない）。
  const deliveredPayTos = verifiedPayToByNetworkOf(rowsOf<Record<string, unknown>>(verifiedPayToRows), Number.POSITIVE_INFINITY);
  const listedPayTo = Date.now() >= Date.parse(LISTED_PAYTO_RULES_ROW.effectiveAtUtc) ? ep.pay_to : null;
  const paytoPreview = paytoChangeSignalsOf(probes, deliveredPayTos, verifiedPayeeWallets, ep.network, listedPayTo);
  if (paytoPreview.currentPayTo) {
    const w = paytoPreview.currentPayTo;
    const hit = rowsOf<{ hit: number }>(
      await db.execute(sql`
        SELECT 1 AS hit FROM verified_payees WHERE lower(wallet) = ${w} LIMIT 1
      `),
    );
    if (hit.length > 0) verifiedPayeeWallets = new Set([w]);
  }
  const paytoChange = paytoChangeSignalsOf(probes, deliveredPayTos, verifiedPayeeWallets, ep.network, listedPayTo);

  const lastDeliveredAt = toIsoUtc(lastSigned?.last_delivered ?? null);
  const declaredSchema = ep.declared_schema ?? null;
  let lastDeliveryOutsideWindow: PurchaseInput | null = null;
  if (l2NeedsDeliveryOutsideWindow({ purchases, declaredSchema, lastDeliveredAt })) {
    // L2 の材料なので、この出品自身の行だけ（兄弟の配達は読まない・2026-12-16 監査）。
    const row = await fetchLastDeliveredPurchaseRow(db, ep.id);
    lastDeliveryOutsideWindow = row ? purchaseInputFromL1WindowRow(row, null) : null;
  }
  const siblingDeclaredSchemaByEndpointId: Record<string, unknown | null> = {};
  let lastSiblingL2DeliveryOutsideWindow: PurchaseInput | null = null;
  let lastExampleQueryL2Outside: PurchaseInput | null = null;
  const exampleQueryL2 =
    opts.decisionAt instanceof Date && l2ExampleQuerySiblingL2At(opts.decisionAt) && exampleQuerySiblingIds.length > 0;
  const regularSiblingIds = [...resourceIdSiblingIds, ...crossNetworkSiblingIds];
  const l2SiblingEndpointIds = [...regularSiblingIds, ...(exampleQueryL2 ? exampleQuerySiblingIds : [])];
  if (opts.includeSiblingPurchases === true && l2SiblingEndpointIds.length > 0) {
    const schemaRows = rowsOf<{ id: string; declared_schema: unknown | null }>(
      await db.execute(sql`
        SELECT id::text AS id, declared_schema
        FROM x402_endpoints
        WHERE ${endpointIdInSql(sql`x402_endpoints.id`, l2SiblingEndpointIds)}
      `),
    );
    for (const r of schemaRows) siblingDeclaredSchemaByEndpointId[r.id] = r.declared_schema ?? null;
    if (!ownHasAnyDelivered(purchases, lastDeliveryOutsideWindow)) {
      const regularRow =
        regularSiblingIds.length > 0
          ? await fetchLastDeliveredPurchaseRow(db, regularSiblingIds, {
              ...purchaseScope,
              l2ExampleQuerySibling: false,
            })
          : null;
      lastSiblingL2DeliveryOutsideWindow = regularRow ? purchaseInputFromL1WindowRow(regularRow, sides, ep.id) : null;
      if (exampleQueryL2) {
        const exampleRow = await fetchLastDeliveredPurchaseRow(db, exampleQuerySiblingIds, {
          ...purchaseScope,
          l2ExampleQuerySibling: true,
        });
        if (exampleRow && rawPurchaseMatchesListing(exampleRow, purchaseScope.listingNetwork, purchaseScope.listingPayTo)) {
          const mapped = purchaseInputFromL1WindowRow(exampleRow, sides, ep.id);
          lastExampleQueryL2Outside = {
            ...mapped,
            siblingListing: true,
            exampleQuerySibling: true,
          };
        }
      }
    }
  }
  const factsInput = {
    ...(opts.decisionAt
      ? {
          catalogSiblingShadowEnabled: l2CatalogSiblingShadowAt(opts.decisionAt),
          exampleQuerySiblingL2Enabled: l2ExampleQuerySiblingL2At(opts.decisionAt),
        }
      : {}),
    probes: ownProbes.map(({ rawMeta: _rawMeta, ...p }) => p),
    l0VerdictsBeforeWindow,
    l0HasProbeBeforeWindow,
    ownHasAnyL0Probe,
    siblingL0,
    purchases,
    settlements30d,
    demandShapeRows,
    payees: ep.payee_id ? [ep.payee_id] : [],
    declaredSchema,
    method: ep.raw_method,
    declaredInput: ep.declared_input ?? null,
    lastAttemptAt: lastAttempt.at,
    lastSignedAttemptAt: toIsoUtc(lastSigned?.last_signed ?? null),
    lastDeliveredAt,
    lastDeliveryOutsideWindow,
    lastSiblingL2DeliveryOutsideWindow,
    lastExampleQueryL2Outside,
    siblingDeclaredSchemaByEndpointId,
    listingNetwork: ep.network ?? null,
    listingPayTo: ep.pay_to ?? null,
  };
  const l1Timeline = l1TimelineOf(factsInput);
  const assembleOut: {
    l2ConformNoRequiredKeys?: boolean;
    l2ConformBinaryMedia?: boolean;
    /** 2026-12-30.1: 欠けたキーが 402 の見本にあるだけ（l2_example_mismatch 用）。 */
    l2ExampleMismatch?: boolean;
    l2FromSibling?: boolean;
    l2SourceDelivery?: PurchaseInput | null;
    l0FromSibling?: boolean;
    l0SiblingEndpointId?: string | null;
  } = {};
  const facts = assembleSellerFacts(factsInput, { l1Timeline, out: assembleOut });
  const l0PickForCause = pickL0Probes(factsInput);
  return {
    facts,
    l2ConformNoRequiredKeys: assembleOut.l2ConformNoRequiredKeys,
    l2ConformBinaryMedia: assembleOut.l2ConformBinaryMedia,
    l2ExampleMismatch: assembleOut.l2ExampleMismatch,
    l0FromSibling: assembleOut.l0FromSibling === true,
    l0SiblingEndpointId: assembleOut.l0SiblingEndpointId ?? null,
    lastAttempt,
    l1NotCounted: l1NotCountedOf(factsInput),
    l0UnverifiedCause: l0UnverifiedCauseOf(
      l0PickForCause.probes,
      l0PickForCause.l0VerdictsBeforeWindow,
      l0PickForCause.l0HasProbeBeforeWindow,
    ),
    l1Timeline,
    verifiedTerms,
    termsByNetwork,
    verifiedPayToByNetwork,
    l2ContentType: l2ContentTypeOf(purchases, facts, lastDeliveryOutsideWindow, assembleOut.l2SourceDelivery ?? null),
    l2PurchaseId: l2PurchaseIdOf(purchases, lastDeliveryOutsideWindow, assembleOut.l2SourceDelivery ?? null),
    siblingEvidenceEndpointIds: siblingEvidenceEndpointIdsOf(
      ep.id,
      rowsOf<Record<string, unknown>>(verifiedTermsRows)[0] ?? null,
      purchases,
      facts.l1.last_purchase_id,
      assembleOut.l2SourceDelivery ?? null,
    ),
    paytoChange,
    inputShapeHash: inputShapeHash(declaredSchema, ep.raw_method),
    sharedListingPayee,
    endpoint: {
      id: ep.id,
      resourceId: ep.resource_id,
      endpointHash: ep.endpoint_hash,
      canonicalUrl: ep.canonical_url,
      method: ep.method,
      payTo: ep.pay_to,
      network: ep.network,
      payeeId: ep.payee_id,
    },
  };
}
