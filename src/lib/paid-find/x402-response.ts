import { b64json, paymentRequirements } from "@/lib/x402/base-usdc";
import { PAID_FIND_PRICE_ATOMIC, paidFindBazaarExtension, paidFindResource } from "./bazaar";

export function paidFindX402Body(resourceUrl: string, payTo: string, error?: string) {
  const accepts = [paymentRequirements({ amount: PAID_FIND_PRICE_ATOMIC, payTo })];
  return {
    x402Version: 2 as const,
    ...(error ? { error } : {}),
    resource: paidFindResource(resourceUrl),
    accepts,
    extensions: { bazaar: paidFindBazaarExtension() },
  };
}

export function paidFindX402Headers(body: Record<string, unknown>): Record<string, string> {
  return { "PAYMENT-REQUIRED": b64json(body) };
}
