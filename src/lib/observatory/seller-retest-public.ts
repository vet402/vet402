// ============================================================
// 売り手頁の「測り直しの申し込み」（2026-12-06）。
//
// 出す物: 申し込みの日付・URL・その申し込みで買った結果（x402_l1_purchases の raw_response_meta->>'sellerRequestId'）と
// 記録頁へのリンク。出さない物: メールの文面・異議の中身・tx（盲検の行を漏らさないため。tx は記録頁が盲検の規則で出す）。
// 元の一覧は seller-retest-requests.ts（リポで公開の正典）。requestedBy が "vet402" の 1 回は売り手の申し込みでないので出さない。
// 売り手頁は支払いのコードを読まない（tests/sellers-no-payment-imports.test.ts）。このファイルも支払いのモジュールを import しない。
// ============================================================
import { unstable_cache } from "next/cache";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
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

export type RetestRequestWithOutcomes = PublicRetestRequest & { purchases: RetestPurchaseOutcome[] };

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

/** その host への売り手の申し込み（日付の新しい順）。申し込みが無ければ空。 */
export function publicRetestRequestsForHost(
  host: string,
  list: readonly SellerRetestRequest[] = SELLER_RETEST_REQUESTS,
): PublicRetestRequest[] {
  const h = host.trim().toLowerCase();
  if (!h) return [];
  return list
    .filter((r) => r.requestedBy !== "vet402" && hostOf(r.url) === h)
    .map((r) => ({
      id: r.id,
      requestedOn: r.requestedOn,
      displayUrl: displayRetestUrl(r.url),
      method: r.method,
      expiresOn: r.expiresOn,
    }))
    .sort((a, b) => b.requestedOn.localeCompare(a.requestedOn) || a.id.localeCompare(b.id));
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

export async function readSellerRetestSection(db: Exec | null, host: string): Promise<RetestRequestWithOutcomes[]> {
  const requests = publicRetestRequestsForHost(host);
  if (requests.length === 0) return [];
  const outcomes = db ? await readRetestOutcomes(db, requests.map((r) => r.id)) : new Map<string, RetestPurchaseOutcome[]>();
  return requests.map((r) => ({ ...r, purchases: outcomes.get(r.id) ?? [] }));
}

/** 申し込みの無い host は DB を読まない（キャッシュも作らない）。 */
const sectionCached = unstable_cache(
  async (host: string) => readSellerRetestSection(getDb(), host),
  ["sellers:retest-requests:v1"],
  { revalidate: PUBLIC_READ_REVALIDATE, tags: ["observatory"] },
);

export async function getSellerRetestSectionCached(host: string): Promise<RetestRequestWithOutcomes[]> {
  if (publicRetestRequestsForHost(host).length === 0) return [];
  return sectionCached(host.trim().toLowerCase());
}
