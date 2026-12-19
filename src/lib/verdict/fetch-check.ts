// ============================================================
// CheckJson、checkApiPath、checkApiUrl を export する。
// 入口: CheckJson、checkApiPath、checkApiUrl。
// ============================================================
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import { SITE_URL } from "@/lib/site-url";

/** The body of GET /api/v1/check (same shape as the MCP check_x402_seller output). */
export type CheckJson = CheckSellerOutput;

/**
 * Path and query of the keyless check. method and endpoint (the id of one listing) are added only when given:
 * a card that shows one listing passes both, so a reader of the link or a re-read from the browser gets that
 * listing's verdict, not another listing of the same URL (2026-12-10 re-audit N4).
 */
export function checkApiPath(httpsUrl: string, opts: { method?: string | null; endpoint?: string | null } = {}): string {
  let q = `url=${encodeURIComponent(httpsUrl)}`;
  if (opts.method) q += `&method=${encodeURIComponent(opts.method.toUpperCase())}`;
  if (opts.endpoint) q += `&endpoint=${encodeURIComponent(opts.endpoint)}`;
  return `/api/v1/check?${q}`;
}

/** Public URL of the keyless check for one listing, shown as the card's source. */
export function checkApiUrl(
  httpsUrl: string,
  opts: { method?: string | null; endpoint?: string | null; origin?: string } = {},
): string {
  return `${opts.origin ?? SITE_URL}${checkApiPath(httpsUrl, opts)}`;
}
