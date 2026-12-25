// ============================================================
// 売り手頁の「測り直しの申し込み」（2026-12-06）。
//
// 出す物: 申し込みの日付・URL・その申し込みで買った結果（x402_l1_purchases の raw_response_meta->>'sellerRequestId'）と
// 記録頁へのリンク。出さない物: メールの文面・異議の中身・tx（盲検の行を漏らさないため。tx は記録頁が盲検の規則で出す）。
// 元の一覧は seller-retest-requests.ts（リポで公開の正典）。requestedBy が "vet402" の 1 回は売り手の申し込みでないので出さない。
// requestedBy が "exchange" の 1 回は別の見出し（2026-12-26 exchange-label）。
// 売り手頁は支払いのコードを読まない（tests/sellers-no-payment-imports.test.ts）。このファイルも支払いのモジュールを import しない。
// ============================================================
import { unstable_cache } from "next/cache";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { sellerHostOf } from "@/lib/sellers/host";
import { publicPurchaseVisible } from "./blind";
import { asyncResultDeliveredPredicate, isDelivered } from "./delivery";
import { PUBLIC_READ_REVALIDATE } from "./public-read-revalidate";
import {
  SELLER_RETEST_PAYER_PLACEHOLDER,
  SELLER_RETEST_REQUESTS,
  SELLER_RETEST_USDC_PLACEHOLDER,
  type SellerRetestRequest,
} from "./seller-retest-requests";

export type PublicRetestRequest = {
  id: string;
  requestedOn: string;
  /** プレースホルダは {payer}・{usdc} に置き換えた表示用の URL。 */
  displayUrl: string;
  method: "GET" | "POST";
  expiresOn: string;
};

export type RetestPurchaseOutcome = {
  endpointId: string;
  attemptedAt: string;
  status: string;
  httpStatusPaid: number | null;
  delivered: boolean;
};

export type RetestRequestWithOutcomes = PublicRetestRequest & {
  purchases: RetestPurchaseOutcome[];
  /** 結果の DB 読みが落ちた（依頼の行自体は一覧から出す）。 */
  outcomesUnreadable?: boolean;
};

/** 購入の行に載せる印（vet402・不明な ID・ID 無しは null）。 */
export type SellerRetestPurchaseLabel = "seller" | "exchange";

export const SELLER_RETEST_LABEL_SENTENCE_SELLER =
  "The seller asked vet402 to make this purchase. It does not change the verdict rules." as const;

export const SELLER_RETEST_LABEL_SENTENCE_EXCHANGE =
  "vet402 offered this purchase to the seller as part of an exchange. The result is published either way, and it does not change the verdict rules." as const;

/** 売り手頁の交換節の導入（結果が無い行があってもそのまま正しい）。行の印は SELLER_RETEST_LABEL_SENTENCE_EXCHANGE。 */
export const SELLER_RETEST_EXCHANGE_SECTION_INTRO =
  "vet402 offered these purchases to the seller as part of an exchange. vet402 publishes each result either way, and the offer does not change the verdict rules." as const;

/** 記録頁で印の読みが落ちたとき、購入表の前に1文だけ出す（行ごとの seller / exchange の文は出さない）。 */
export const RETEST_LABELS_UNAVAILABLE_SENTENCE =
  "vet402 could not read who started each purchase below. Some may have been requested by the seller or offered by vet402." as const;

/** 売り手頁で依頼の結果の読みが落ちたとき、行ごとに出す。 */
export const RETEST_OUTCOMES_UNREADABLE_SENTENCE = "The result could not be read just now." as const;

export function sellerRetestLabelSentence(label: SellerRetestPurchaseLabel): string {
  return label === "exchange" ? SELLER_RETEST_LABEL_SENTENCE_EXCHANGE : SELLER_RETEST_LABEL_SENTENCE_SELLER;
}

/**
 * 台帳の sellerRequestId から印を引く（2026-12-26 exchange-label）。
 * 一覧に無い ID・vet402・空は null。省略と "seller" は売り手の申し込み。
 */
export function sellerRetestLabelForPurchaseId(
  sellerRequestId: string | null | undefined,
  list: readonly SellerRetestRequest[] = SELLER_RETEST_REQUESTS,
): SellerRetestPurchaseLabel | null {
  if (sellerRequestId == null || sellerRequestId.trim() === "") return null;
  const req = list.find((r) => r.id === sellerRequestId);
  if (!req) return null;
  if (req.requestedBy === "vet402") return null;
  if (req.requestedBy === "exchange") return "exchange";
  return "seller";
}

function isSellerAskedRetest(r: SellerRetestRequest): boolean {
  return r.requestedBy !== "vet402" && r.requestedBy !== "exchange";
}

function isExchangeRetest(r: SellerRetestRequest): boolean {
  return r.requestedBy === "exchange";
}

export function displayRetestUrl(template: string): string {
  return template.split(SELLER_RETEST_PAYER_PLACEHOLDER).join("{payer}").split(SELLER_RETEST_USDC_PLACEHOLDER).join("{usdc}");
}

function hostOf(url: string): string | null {
  try {
    return new URL(displayRetestUrl(url).replace(/[{}]/g, "")).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function mapPublicRetestRequests(
  host: string,
  list: readonly SellerRetestRequest[],
  pick: (r: SellerRetestRequest) => boolean,
): PublicRetestRequest[] {
  const h = host.trim().toLowerCase();
  if (!h) return [];
  return list
    .filter((r) => pick(r) && hostOf(r.url) === h)
    .map((r) => ({
      id: r.id,
      requestedOn: r.requestedOn,
      displayUrl: displayRetestUrl(r.url),
      method: r.method,
      expiresOn: r.expiresOn,
    }))
    .sort((a, b) => b.requestedOn.localeCompare(a.requestedOn) || a.id.localeCompare(b.id));
}

/**
 * その host の購入に印が付きうるか（一覧に seller か exchange の行がある host だけ true）。
 * false の host では、記録頁は印のための DB の読みを 1 本も足さない（tests/record-page-reads-p2.pg.test.ts の文の数）。
 */
export function hostMayHaveRetestLabels(
  host: string,
  list: readonly SellerRetestRequest[] = SELLER_RETEST_REQUESTS,
): boolean {
  const h = host.trim().toLowerCase();
  // 記録頁の host は sellerHostOf を通した値。同じ規則に通してから比べる。
  return h !== "" && list.some((r) => r.requestedBy !== "vet402" && sellerHostOf(hostOf(r.url) ?? "") === h);
}

/** その host への売り手の申し込み（日付の新しい順）。申し込みが無ければ空。 */
export function publicRetestRequestsForHost(
  host: string,
  list: readonly SellerRetestRequest[] = SELLER_RETEST_REQUESTS,
): PublicRetestRequest[] {
  return mapPublicRetestRequests(host, list, isSellerAskedRetest);
}

/** その host への交換の申し出（日付の新しい順）。行が無ければ空。 */
export function publicExchangeRetestRequestsForHost(
  host: string,
  list: readonly SellerRetestRequest[] = SELLER_RETEST_REQUESTS,
): PublicRetestRequest[] {
  return mapPublicRetestRequests(host, list, isExchangeRetest);
}

/** 1 申し込みに出す購入の上限（古い行から数えず、新しい行から）。 */
export const RETEST_PURCHASES_PER_REQUEST = 5;

type Exec = { execute: (q: ReturnType<typeof sql>) => Promise<unknown> };

function rowsOf(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) return raw as Record<string, unknown>[];
  return ((raw as { rows?: Record<string, unknown>[] }).rows ?? []) as Record<string, unknown>[];
}

function isoOf(v: unknown): string {
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? String(v) : d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** 申し込み ID ごとの購入（新しい順）。書き込みはしない。 */
export async function readRetestOutcomes(db: Exec, ids: readonly string[]): Promise<Map<string, RetestPurchaseOutcome[]>> {
  const out = new Map<string, RetestPurchaseOutcome[]>();
  if (ids.length === 0) return out;
  const raw = await db.execute(sql`
    SELECT pu.raw_response_meta->>'sellerRequestId' AS request_id,
           pu.endpoint_id, pu.attempted_at, pu.status, pu.http_status_paid, pu.payload_non_empty,
           (${sql.raw(asyncResultDeliveredPredicate("pu"))}) AS async_result_delivered
    FROM x402_l1_purchases pu
    WHERE pu.raw_response_meta->>'sellerRequestId' IN (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )})
      AND ${sql.raw(publicPurchaseVisible("pu"))}
    ORDER BY pu.attempted_at DESC
  `);
  for (const r of rowsOf(raw)) {
    const id = String(r.request_id);
    const list = out.get(id) ?? [];
    if (list.length >= RETEST_PURCHASES_PER_REQUEST) continue;
    const httpStatusPaid = r.http_status_paid === null || r.http_status_paid === undefined ? null : Number(r.http_status_paid);
    const status = String(r.status);
    list.push({
      endpointId: String(r.endpoint_id),
      attemptedAt: isoOf(r.attempted_at),
      status,
      httpStatusPaid,
      delivered: isDelivered({
        status,
        httpStatusPaid,
        payloadNonEmpty: r.payload_non_empty === null || r.payload_non_empty === undefined ? null : Boolean(r.payload_non_empty),
        asyncResultDelivered: r.async_result_delivered === true,
      }),
    });
    out.set(id, list);
  }
  return out;
}

async function readRetestSection(
  db: Exec | null,
  host: string,
  requests: PublicRetestRequest[],
): Promise<RetestRequestWithOutcomes[]> {
  if (requests.length === 0) return [];
  if (!db) return unreadableRetestRows(requests);
  try {
    const outcomes = await readRetestOutcomes(db, requests.map((r) => r.id));
    return requests.map((r) => ({ ...r, purchases: outcomes.get(r.id) ?? [] }));
  } catch {
    return unreadableRetestRows(requests);
  }
}

export async function readSellerRetestSection(
  db: Exec | null,
  host: string,
  list: readonly SellerRetestRequest[] = SELLER_RETEST_REQUESTS,
): Promise<RetestRequestWithOutcomes[]> {
  return readRetestSection(db, host, publicRetestRequestsForHost(host, list));
}

export async function readExchangeRetestSection(
  db: Exec | null,
  host: string,
  list: readonly SellerRetestRequest[] = SELLER_RETEST_REQUESTS,
): Promise<RetestRequestWithOutcomes[]> {
  return readRetestSection(db, host, publicExchangeRetestRequestsForHost(host, list));
}

/** 申し込みの無い host は DB を読まない（キャッシュも作らない）。 */
const sellerSectionCached = unstable_cache(
  async (host: string) => readSellerRetestSection(getDb(), host),
  ["sellers:retest-requests:v1"],
  { revalidate: PUBLIC_READ_REVALIDATE, tags: ["observatory"] },
);

const exchangeSectionCached = unstable_cache(
  async (host: string) => readExchangeRetestSection(getDb(), host),
  ["sellers:exchange-retest-requests:v1"],
  { revalidate: PUBLIC_READ_REVALIDATE, tags: ["observatory"] },
);

function unreadableRetestRows(requests: PublicRetestRequest[]): RetestRequestWithOutcomes[] {
  return requests.map((r) => ({ ...r, purchases: [], outcomesUnreadable: true }));
}

export async function getSellerRetestSectionCached(host: string): Promise<RetestRequestWithOutcomes[]> {
  const requests = publicRetestRequestsForHost(host);
  if (requests.length === 0) return [];
  if (!getDb()) return unreadableRetestRows(requests);
  try {
    return await sellerSectionCached(host.trim().toLowerCase());
  } catch (error) {
    logServerErrorSafe("sellers.retest-requests-section", error);
    return unreadableRetestRows(requests);
  }
}

export async function getExchangeRetestSectionCached(host: string): Promise<RetestRequestWithOutcomes[]> {
  const requests = publicExchangeRetestRequestsForHost(host);
  if (requests.length === 0) return [];
  if (!getDb()) return unreadableRetestRows(requests);
  try {
    return await exchangeSectionCached(host.trim().toLowerCase());
  } catch (error) {
    logServerErrorSafe("sellers.exchange-retest-requests-section", error);
    return unreadableRetestRows(requests);
  }
}
