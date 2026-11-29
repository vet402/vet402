import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import { SITE_URL } from "@/lib/site-url";

/** The body of GET /api/v1/check (same shape as the MCP check_x402_seller output). */
export type CheckJson = CheckSellerOutput;

/** Public URL of the keyless check for one listing, shown as the card's source. */
export function checkApiUrl(httpsUrl: string, origin: string = SITE_URL): string {
  return `${origin}/api/v1/check?url=${encodeURIComponent(httpsUrl)}`;
}
