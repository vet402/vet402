// ============================================================
// /observatory/e/<id> の文字だけの版（2026-12-28）。/observatory/e/<id>.md と、道具で読む /observatory/e/<id> が proxy からここへ来る。
// 読む物は頁と同じ（getRecordPageDataCached と readRecordPageCheck）。回数の上限も頁と同じ枠（src/lib/observatory/record-page-limit.ts）。
// ============================================================
import { sideWord, UNDER_RECHECK } from "@/components/site/sellers/SellersViews";
import { isDatabaseConfigured } from "@/lib/db/client";
import { NOT_FOUND_TEXT } from "@/lib/front-door/not-found-text";
import { asNegotiated } from "@/lib/front-door/text-response";
import { renderRecordMarkdown } from "@/lib/markdown/record-page";
import { blockFixDeadline, readBlockFixes } from "@/lib/observatory/block-fix-read";
import { getRecordPageDataCached, type RecordPageData } from "@/lib/observatory/record-page-cached-reads";
import { recordRowKey } from "@/lib/sellers/board";
import { SITE_URL } from "@/lib/site-url";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { UUID_RE } from "@/lib/validation/uuid";
import { readRecordPageCheck } from "@/lib/verdict/record-page-check";

export const dynamic = "force-dynamic";

const UNREAD_TEXT = "NOT CHECKED. vet402 could not read its records just now. Try again in a minute.\n";

function answer(body: string, status: number, headers: Record<string, string> = {}): Response {
  // 記録の頁の noindex は中身で決まる（recordPageNoindex）。文字だけの版は、どれも検索に載せない。
  return asNegotiated(new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": "noindex", ...headers } }));
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID_RE.test(id)) return answer(NOT_FOUND_TEXT, 404);
  if (!isDatabaseConfigured()) return answer(UNREAD_TEXT, 503, { "Retry-After": "60" });
  let data: RecordPageData | null;
  try {
    data = await getRecordPageDataCached(id);
  } catch (error) {
    logServerErrorSafe("observatory.record-md", error);
    return answer(UNREAD_TEXT, 503, { "Retry-After": "60" });
  }
  if (!data) return answer(NOT_FOUND_TEXT, 404);
  const { detail, sides } = data;
  const fixDeadline = blockFixDeadline();
  const check = await readRecordPageCheck(detail.endpoint.resourceUrl, {
    observatoryId: detail.endpoint.id,
    method: detail.endpoint.method ?? undefined,
    prefetch: data.cardPrefetch,
  });
  const sideWords = detail.purchases.map((p) => {
    const row = sides?.rows.get(recordRowKey(p.attemptedAt, p.status, p.txHash));
    return row ? `${sideWord(row)}${row.confirmedSeller ? ` (${UNDER_RECHECK})` : ""}` : null;
  });
  return answer(renderRecordMarkdown({ detail, check, sideWords, blockFixes: await readBlockFixes(check, detail.endpoint.id, fixDeadline, detail.probes[0]?.reasonDetail ?? null) }), 200, {
    "Content-Type": "text/markdown; charset=utf-8",
    Link: `<${SITE_URL}/observatory/e/${detail.endpoint.id}>; rel="canonical"`,
  });
}
