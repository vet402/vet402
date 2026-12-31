// ============================================================
// 2026-12-08 監査 N-4: 記録ページ（/observatory/e/[id]）の判定カードをサーバーで描くための読み。
// /check?url= のページは GET /api/v1/check と同じキャッシュ（getCheckSellerCached・60 秒）を使う。
// 記録ページ（observatoryId つき）は同じ checkSeller をその場で呼び、カードに出さない2つの読みだけを外す
// （代替の候補と、同じ URL の他の出品。どちらも候補ごとに判定を1回ずつ計算する）。判定・理由・購入は変わらない。
// 代替の無い本文を API のキャッシュへ載せないよう、別の鍵の 60 秒キャッシュ（getRecordCardCheckCached）を使う
// （2026-12-21・1表示あたり約44回の DB 読みのうち多くがこの2つだった）。
// 回数制限・外部呼び出しの数え（client_usage）は通らない（ページの描画であって API の呼び手ではない）。
// 遅い・読めないときは null を返し、カードは従来どおりブラウザから読む。ページは止めない。
// /sellers からは使わない（tests/sellers-no-payment-imports.test.ts の縛り）。
// ============================================================
import { getCheckSellerCached, getRecordCardCheckCached } from "@/lib/api/check-seller-cache";
import { otherMethodVerdicts, type OtherMethodVerdict } from "@/lib/answer-summary/other-methods";
import { mcpDeps } from "@/lib/mcp/deps";
import type { CheckSellerDeps } from "@/lib/mcp/tools";
import { isPathTemplate } from "@/lib/observatory/path-template";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { withRecordCardPrefetch, type RecordCardPrefetch } from "@/lib/observatory/record-page-prefetch";
import type { EndpointRef } from "@/lib/resolve/lookup";
import type { CheckJson } from "@/lib/verdict/fetch-check";

/** 記録頁の本体で読んだ値（record-page-cached-reads.ts の cardPrefetch）。2026-12-22 費用の第2段 P2。 */
export type RecordPageCardPrefetch = RecordCardPrefetch & { endpointHit: { ref: EndpointRef; network: string | null } };

export const RECORD_PAGE_CHECK_TIMEOUT_MS = 2_500;

export type RecordPageCheckReader = (url: string, method?: string) => Promise<CheckJson>;

const defaultReader: RecordPageCheckReader = (url, method) =>
  getCheckSellerCached({ ...mcpDeps(), captureUsageNetwork: () => {} }, method ? { url, method } : { url });

/**
 * 記録ページのカードが使わない読みを外した deps。判定に使う読みは mcpDeps のまま。
 * prefetch があれば、その出品の endpointById は本体で読んだ行から組んだ同じ答えを返す（2026-12-22 P2・同じ行の読みを省く）。
 */
export function recordCardDeps(base: CheckSellerDeps = mcpDeps(), prefetch?: RecordPageCardPrefetch): CheckSellerDeps {
  const baseEndpointById = base.endpointById;
  return {
    ...base,
    captureUsageNetwork: () => {},
    verdictAlternativesIndex: undefined,
    sameResourceListings: async () => [],
    ...(prefetch && baseEndpointById
      ? {
          endpointById: (id: string) =>
            id === prefetch.endpointId ? Promise.resolve(prefetch.endpointHit) : baseEndpointById(id),
        }
      : {}),
  };
}

async function readByObservatoryId(
  observatoryId: string,
  listingUrl: string,
  method?: string,
  prefetch?: RecordPageCardPrefetch,
): Promise<CheckJson> {
  const p = prefetch && prefetch.endpointId === observatoryId ? prefetch : undefined;
  return withRecordCardPrefetch(p, () =>
    getRecordCardCheckCached(recordCardDeps(mcpDeps(), p), { url: listingUrl, method, observatoryId }),
  );
}

/** /check の頁で、掲載が無い時の、同じ URL の別の method の判定。読めない・遅い時は空（頁は止めない）。 */
export async function readCheckPageOtherMethods(
  check: CheckJson | null,
  url: string,
  method: string | null,
  deps: CheckSellerDeps = mcpDeps(),
  timeoutMs = RECORD_PAGE_CHECK_TIMEOUT_MS,
): Promise<OtherMethodVerdict[]> {
  if (!check) return [];
  const quiet = { ...deps, captureUsageNetwork: () => {} };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<OtherMethodVerdict[]>((resolve) => {
    timer = setTimeout(() => resolve([]), timeoutMs);
  });
  return Promise.race([otherMethodVerdicts(check, quiet, { url, method }, (input) => getCheckSellerCached(quiet, input)), late]).finally(() => clearTimeout(timer));
}

export async function readRecordPageCheck(
  listingUrl: string,
  // 2026-12-08 監査 r2 B: /check?url=&method= のページも同じ読みを使う（method は /api/v1/check と同じく任意）。
  opts: {
    reader?: RecordPageCheckReader;
    timeoutMs?: number;
    method?: string;
    observatoryId?: string;
    /** 記録頁の本体で読んだ値（observatoryId と同じ出品のときだけ使う）。 */
    prefetch?: RecordPageCardPrefetch;
  } = {},
): Promise<CheckJson | null> {
  if (isPathTemplate(listingUrl)) return null;
  const reader =
    opts.reader ??
    (opts.observatoryId
      ? () => readByObservatoryId(opts.observatoryId!, listingUrl, opts.method, opts.prefetch)
      : defaultReader);
  const timeoutMs = opts.timeoutMs ?? RECORD_PAGE_CHECK_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    const out = await Promise.race([opts.method ? reader(listingUrl, opts.method) : reader(listingUrl), timeout]);
    if (!out) return null;
    const { attachProtectTermsToCheck, protectCheckAttachInputOf } = await import("@/lib/protect-terms/attach");
    const enriched = await attachProtectTermsToCheck(out, protectCheckAttachInputOf(out));
    // 停止中（spending_halted）や判定の無い本文は、ブラウザ側の読みと同じく扱う（カードがそのまま描く）。
    return enriched;
  } catch (error) {
    logServerErrorSafe("record_page_check", error);
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const PURCHASE_EVIDENCE_ENDPOINT_RE = /\/observatory\/(?:e|endpoints)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

type SiblingPurchaseCheckInput = {
  reasons?: readonly { evidence?: readonly { kind: string; id: string | null; url: string | null }[] }[];
  same_resource_listings?: readonly { record_url: string }[];
};

function observatoryIdFromListingUrl(url: string): string | null {
  const hit = PURCHASE_EVIDENCE_ENDPOINT_RE.exec(url);
  return hit?.[1] ?? null;
}

/** 判定カードの購入根拠が別掲載を指すとき、その observatory id（DB を増やさない）。 */
export function siblingPurchaseListingIdFromCheck(
  check: SiblingPurchaseCheckInput | null,
  ownObservatoryId: string,
  network: string | null,
): string | null {
  if (!check || !network) return null;
  const networkPrefix = `${network}:`;
  const siblingListingIds = new Set(
    (check.same_resource_listings ?? [])
      .map((row) => observatoryIdFromListingUrl(row.record_url))
      .filter((id): id is string => Boolean(id)),
  );
  if (siblingListingIds.size === 0) return null;
  for (const reason of check.reasons ?? []) {
    for (const ev of reason.evidence ?? []) {
      if (ev.kind !== "purchase" || !ev.url || !ev.id?.startsWith(networkPrefix)) continue;
      const listingId = observatoryIdFromListingUrl(ev.url);
      if (listingId && listingId !== ownObservatoryId && siblingListingIds.has(listingId)) return listingId;
    }
  }
  return null;
}
