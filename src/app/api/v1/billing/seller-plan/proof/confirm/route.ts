import { NextRequest } from "next/server";

import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { handleSellerPlanProofConfirmHttp } from "@/lib/billing/seller-plan-handler";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  return handleSellerPlanProofConfirmHttp(request);
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
