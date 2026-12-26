import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { runProtectPayerResolveBatch } from "@/lib/protect/payer-worker";
import { cronFailure } from "@/lib/cron/failure";

export const maxDuration = 60;

export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  try {
    const result = await runProtectPayerResolveBatch();
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return cronFailure("protect-payer-resolve", error);
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);