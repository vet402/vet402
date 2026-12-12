// ============================================================
// overageResource、overageX402Body、overageX402Headers、OVERAGE_EXPOSE_HEADERS、overageExposeHeaders を export する。
// 入口: overageResource、overageX402Body、overageX402Headers、OVERAGE_EXPOSE_HEADERS、overageExposeHeaders。
// ============================================================
import { b64json, paymentRequirements } from "@/lib/x402/base-usdc";
import { routeUrlOnly } from "@/lib/paid-check/bazaar";
import { overagePriceAtomic } from "./config";

/**
 * The resource of an overage payment: the route alone (origin + path). The caller's query
 * (the URL being checked), a # and userinfo stay out of the 402 and out of what CDP receives
 * (2026-12-08, same rule as the paid check).
 */
export function overageResource(resourceUrl: string) {
  return {
    url: routeUrlOnly(resourceUrl),
    description:
      "One keyless decision after the free daily limit. Payment in USDC on Base (eip155:8453) via the CDP x402 facilitator.",
    mimeType: "application/json",
  };
}

export function overageX402Body(resourceUrl: string, payTo: string) {
  const amount = overagePriceAtomic();
  const accepts = [paymentRequirements({ amount, payTo })];
  return {
    x402Version: 2 as const,
    resource: overageResource(resourceUrl),
    accepts,
  };
}

export function overageX402Headers(body: Record<string, unknown>): Record<string, string> {
  return { "PAYMENT-REQUIRED": b64json(body) };
}

export const OVERAGE_EXPOSE_HEADERS =
  "WWW-Authenticate, PAYMENT-REQUIRED, PAYMENT-RESPONSE, Payment-Receipt, X-Payment-Status";

export function overageExposeHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "Cache-Control": "no-store",
    "Access-Control-Expose-Headers": OVERAGE_EXPOSE_HEADERS,
    ...extra,
  };
}