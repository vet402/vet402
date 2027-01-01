import type { NextRequest } from "next/server";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { withKeyedUsage } from "@/lib/api/client-usage-keyed";
import { handleDecisionLogPayment } from "@/lib/decision-log/payment";
import { productionDecisionLogPaymentDeps } from "@/lib/decision-log/payment-deps";

export const dynamic = "force-dynamic";
export const maxDuration = 20;

async function handlePOST(request: NextRequest): Promise<Response> {
  return handleDecisionLogPayment(request, productionDecisionLogPaymentDeps());
}

export const POST = withKeyedUsage("rest:decision-log-payment", handlePOST);
const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;