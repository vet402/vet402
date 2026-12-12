// ============================================================
// paidCheckX402Body、paidCheckX402Headers を export する。
// 入口: paidCheckX402Body、paidCheckX402Headers。
// ============================================================
import { b64json, paymentRequirements } from "@/lib/x402/base-usdc";
import { paidCheckPriceAtomic } from "./config";
import { paidCheckBazaarExtension, paidCheckResource } from "./bazaar";

export function paidCheckX402Body(resourceUrl: string, payTo: string, error?: string) {
  const amount = paidCheckPriceAtomic();
  const accepts = [paymentRequirements({ amount, payTo })];
  return {
    x402Version: 2 as const,
    ...(error ? { error } : {}),
    resource: paidCheckResource(resourceUrl),
    accepts,
    extensions: { bazaar: paidCheckBazaarExtension() },
  };
}

export function paidCheckX402Headers(body: Record<string, unknown>): Record<string, string> {
  return { "PAYMENT-REQUIRED": b64json(body) };
}
