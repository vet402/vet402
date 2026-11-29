import { NextRequest } from "next/server";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { handlePaidCheck } from "@/lib/paid-check/handler";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  return handlePaidCheck(request);
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
// HEAD answers like an unpaid GET (402 challenge or 503) and never settles a payment.
export const HEAD = headFromGet((request: NextRequest) => handlePaidCheck(request, {}, { ignorePayment: true }));