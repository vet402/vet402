import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { notifyAllowlistChanges } from "@/lib/observatory/allowlist-notify";
import { paidChangeNotifyEnabled } from "@/lib/observatory/paid-change-notify";
import { cronFailure } from "@/lib/cron/failure";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  if (!paidChangeNotifyEnabled()) {
    return NextResponse.json({ ok: true, processed: 0, dispatched: 0, skipped: "flag_off" });
  }
  try {
    const result = await notifyAllowlistChanges();
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return cronFailure("allowlist-notify", error);
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);