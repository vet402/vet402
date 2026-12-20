import { NextRequest } from "next/server";

import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { handleSellerPlanGrantStatusHttp, handleSellerPlanHttp } from "@/lib/billing/seller-plan-handler";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  return handleSellerPlanGrantStatusHttp(request);
}

export const HEAD = headFromGet(GET);

export async function POST(request: NextRequest) {
  return handleSellerPlanHttp(request);
}

const __disallowed = exportDisallowedMethodHandlers(["GET", "POST"]);
export const { PUT, PATCH, DELETE, OPTIONS } = __disallowed;
