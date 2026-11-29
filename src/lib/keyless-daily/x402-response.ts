import { b64json, paymentRequirements } from "@/lib/x402/base-usdc";
import { overagePriceAtomic } from "./config";

export function overageX402Body(resourceUrl: string, payTo: string) {
  const amount = overagePriceAtomic();
  const accepts = [paymentRequirements({ amount, payTo })];
  return {
    x402Version: 2 as const,
    resource: {
      url: resourceUrl,
      description:
        "One keyless decision after the free daily limit. Payment in USDC on Base (eip155:8453) via the CDP x402 facilitator.",
      mimeType: "application/json",
    },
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