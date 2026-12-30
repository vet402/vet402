// ============================================================
// 頁の URL のまま文字で読む相手への答え（src/proxy.ts から来る・2026-12-28）。
// 中身は名指しの .md の route をそのまま呼ぶ。同じ URL に HTML もあるので、ヘッダだけを「どこにも残さない」に替える。
// ============================================================
import * as answerPage from "@/app/blog/md/[slug]/route";
import * as connect from "@/app/connect.md/route";
import * as erc8004 from "@/app/erc-8004.md/route";
import * as errors from "@/app/errors.md/route";
import * as errorPage from "@/app/errors/md/[slug]/route";
import * as still402 from "@/app/errors/md/x402-keeps-returning-402-after-payment/route";
import * as integrity from "@/app/integrity.md/route";
import * as methodology from "@/app/observatory/methodology.md/route";
import * as trackRecord from "@/app/track-record.md/route";
import * as agentPaymentSafety from "@/app/x402/agent-payment-safety.md/route";
import * as checkASeller from "@/app/x402/check-a-seller.md/route";
import * as claudeCursorSpendingLimit from "@/app/x402/claude-cursor-spending-limit.md/route";
import * as x402PaymentTimeoutRetry from "@/app/x402/x402-payment-timed-out-retry.md/route";
import * as glossary from "@/app/x402/glossary.md/route";
import * as sellerReputationApi from "@/app/x402/seller-reputation-api.md/route";
import * as statistics from "@/app/x402/statistics.md/route";
import * as trustScore from "@/app/x402/trust-score.md/route";
import { ANSWER_PATHS } from "@/lib/answers/posts";
import { NOT_FOUND_TEXT } from "@/lib/front-door/not-found-text";
import type { PageWithMd } from "@/lib/front-door/paths";
import { asNegotiated } from "@/lib/front-door/text-response";
import { STILL_402_PATH } from "@/lib/x402-errors/still-402";

export const dynamic = "force-dynamic";

const PAGES: Record<PageWithMd, () => Response | Promise<Response>> = {
  "/connect": connect.GET,
  "/erc-8004": erc8004.GET,
  "/errors": errors.GET,
  "/integrity": integrity.GET,
  "/observatory/methodology": methodology.GET,
  "/track-record": trackRecord.GET,
  "/x402/agent-payment-safety": agentPaymentSafety.GET,
  "/x402/check-a-seller": checkASeller.GET,
  "/x402/claude-cursor-spending-limit": claudeCursorSpendingLimit.GET,
  "/x402/glossary": glossary.GET,
  "/x402/seller-reputation-api": sellerReputationApi.GET,
  "/x402/statistics": statistics.GET,
  "/x402/trust-score": trustScore.GET,
  "/x402/x402-payment-timed-out-retry": x402PaymentTimeoutRetry.GET,
};

async function answerFor(request: Request, path: string): Promise<Response> {
  if (Object.hasOwn(PAGES, path)) return PAGES[path as PageWithMd]();
  if (path === STILL_402_PATH) return still402.GET();
  if (ANSWER_PATHS.includes(path)) return answerPage.GET(request, { params: Promise.resolve({ slug: path.slice("/blog/".length) }) });
  const slug = /^\/errors\/([a-z0-9-]+)$/.exec(path)?.[1];
  if (slug) return errorPage.GET(request, { params: Promise.resolve({ slug }) });
  return new Response(NOT_FOUND_TEXT, { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

export async function GET(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  return asNegotiated(await answerFor(request, `/${(await params).path.join("/")}`));
}
