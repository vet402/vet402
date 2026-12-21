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
import { mcpDeps } from "@/lib/mcp/deps";
import type { CheckSellerDeps } from "@/lib/mcp/tools";
import { isPathTemplate } from "@/lib/observatory/path-template";
import type { CheckJson } from "@/lib/verdict/fetch-check";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const RECORD_PAGE_CHECK_TIMEOUT_MS = 2_500;

export type RecordPageCheckReader = (url: string, method?: string) => Promise<CheckJson>;

const defaultReader: RecordPageCheckReader = (url, method) =>
  getCheckSellerCached({ ...mcpDeps(), captureUsageNetwork: () => {} }, method ? { url, method } : { url });

/** 記録ページのカードが使わない読みを外した deps。判定に使う読みは mcpDeps のまま。 */
export function recordCardDeps(base: CheckSellerDeps = mcpDeps()): CheckSellerDeps {
  return {
    ...base,
    captureUsageNetwork: () => {},
    verdictAlternativesIndex: undefined,
    sameResourceListings: async () => [],
  };
}

async function readByObservatoryId(
  observatoryId: string,
  listingUrl: string,
  method?: string,
): Promise<CheckJson> {
  return getRecordCardCheckCached(recordCardDeps(), { url: listingUrl, method, observatoryId });
}

export async function readRecordPageCheck(
  listingUrl: string,
  // 2026-12-08 監査 r2 B: /check?url=&method= のページも同じ読みを使う（method は /api/v1/check と同じく任意）。
  opts: { reader?: RecordPageCheckReader; timeoutMs?: number; method?: string; observatoryId?: string } = {},
): Promise<CheckJson | null> {
  if (isPathTemplate(listingUrl)) return null;
  const reader =
    opts.reader ??
    (opts.observatoryId
      ? () => readByObservatoryId(opts.observatoryId!, listingUrl, opts.method)
      : defaultReader);
  const timeoutMs = opts.timeoutMs ?? RECORD_PAGE_CHECK_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    const out = await Promise.race([opts.method ? reader(listingUrl, opts.method) : reader(listingUrl), timeout]);
    if (!out) return null;
    // 停止中（spending_halted）や判定の無い本文は、ブラウザ側の読みと同じく扱う（カードがそのまま描く）。
    return out;
  } catch (error) {
    logServerErrorSafe("record_page_check", error);
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
