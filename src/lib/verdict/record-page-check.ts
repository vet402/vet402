// ============================================================
// 2026-12-08 監査 N-4: 記録ページ（/observatory/e/[id]）の判定カードをサーバーで描くための読み。
// GET /api/v1/check と同じキャッシュ（getCheckSellerCached・60 秒）を使うので、答えは API と同じ。
// 回数制限・外部呼び出しの数え（client_usage）は通らない（ページの描画であって API の呼び手ではない）。
// 遅い・読めないときは null を返し、カードは従来どおりブラウザから読む。ページは止めない。
// /sellers からは使わない（tests/sellers-no-payment-imports.test.ts の縛り）。
// ============================================================
import { getCheckSellerCached } from "@/lib/api/check-seller-cache";
import { mcpDeps } from "@/lib/mcp/deps";
import { isPathTemplate } from "@/lib/observatory/path-template";
import type { CheckJson } from "@/lib/verdict/fetch-check";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const RECORD_PAGE_CHECK_TIMEOUT_MS = 2_500;

export type RecordPageCheckReader = (url: string, method?: string) => Promise<CheckJson>;

const defaultReader: RecordPageCheckReader = (url, method) =>
  getCheckSellerCached({ ...mcpDeps(), captureUsageNetwork: () => {} }, method ? { url, method } : { url });

async function readByObservatoryId(
  observatoryId: string,
  listingUrl: string,
  method?: string,
): Promise<CheckJson> {
  return getCheckSellerCached(
    { ...mcpDeps(), captureUsageNetwork: () => {} },
    { url: listingUrl, method, observatoryId },
  );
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
