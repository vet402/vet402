import { b64json, paymentRequirements } from "@/lib/x402/base-usdc";
import { paidCheckPriceAtomic } from "./config";

export function paidCheckX402Body(resourceUrl: string, payTo: string, error?: string) {
  const amount = paidCheckPriceAtomic();
  const accepts = [paymentRequirements({ amount, payTo })];
  return {
    x402Version: 2 as const,
    ...(error ? { error } : {}),
    resource: {
      url: resourceUrl,
      description:
        "Same JSON as key-less GET /api/v1/check for one seller URL, without the per-IP minute cap. Payment in USDC on Base (eip155:8453) via the CDP x402 facilitator.",
      mimeType: "application/json",
    },
    accepts,
  };
}

export function paidCheckX402Headers(body: Record<string, unknown>): Record<string, string> {
  return { "PAYMENT-REQUIRED": b64json(body) };
}