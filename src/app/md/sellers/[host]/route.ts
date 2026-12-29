// /sellers/<host> を道具か text/markdown で読む相手への答え（src/proxy.ts から来る）。同じ URL に HTML もあるので no-store。
import { NOT_FOUND_TEXT } from "@/lib/front-door/not-found-text";
import { asNegotiated } from "@/lib/front-door/text-response";
import { markdownResponse } from "@/lib/markdown/response";
import { resolveSellerPage, type SellerPageData } from "@/lib/sellers/board";
import { getPurchasedHostsCached, getSellerBoardCached, getSellerDetailCached, getSellerOtherChainsCached } from "@/lib/sellers/cached";
import { parseSellerHostParam } from "@/lib/sellers/host";
import { sellerHostText } from "@/lib/sellers/host-text";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { SITE_URL } from "@/lib/site-url";

export const dynamic = "force-dynamic";

const LOADERS = {
  board: getSellerBoardCached,
  detail: getSellerDetailCached,
  purchasedHosts: getPurchasedHostsCached,
  otherChains: getSellerOtherChainsCached,
};

const plain = (status: number, body: string, extra: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...extra } });

export async function GET(_request: Request, { params }: { params: Promise<{ host: string }> }) {
  const host = parseSellerHostParam((await params).host);
  if (!host) return plain(404, NOT_FOUND_TEXT);
  let data: SellerPageData;
  try {
    data = await resolveSellerPage(host, LOADERS);
  } catch (error) {
    logServerErrorSafe("sellers.host-text", error);
    return plain(503, "503. vet402 could not read its records just now. Try again in a minute.\n", { "Retry-After": "60" });
  }
  if (data.kind === "none") {
    return plain(404, `404. vet402 has no listing or purchase for this host. To look up one URL: GET ${SITE_URL}/api/v1/check?url=<encoded URL>\nFor sellers: ${SITE_URL}/docs/sellers.md\n`);
  }
  return asNegotiated(markdownResponse(sellerHostText(host, data), 0, `/sellers/${host}`));
}
