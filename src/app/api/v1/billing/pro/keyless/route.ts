import { NextRequest } from "next/server";
import { apiMethodNotAllowed } from "@/lib/api/method-not-allowed";
import { applyPaidCors, paidCorsOptionsResponse, withPaidCors } from "@/lib/api/paid-cors";
import { handleProKeylessHttp } from "@/lib/billing/pro-keyless-handler";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ALLOWED = ["POST", "OPTIONS"] as const;

export async function POST(request: NextRequest) {
  return withPaidCors(request, () => handleProKeylessHttp(request));
}

export function OPTIONS() {
  return paidCorsOptionsResponse("POST, OPTIONS");
}

const methodNotAllowed = () => applyPaidCors(apiMethodNotAllowed(ALLOWED));
export const GET = methodNotAllowed;
export const HEAD = methodNotAllowed;
export const PUT = methodNotAllowed;
export const PATCH = methodNotAllowed;
export const DELETE = methodNotAllowed;
