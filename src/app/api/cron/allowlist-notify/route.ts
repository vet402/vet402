import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { acquireLeaseFailClosed } from "@/lib/cron/lease-fail-closed";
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
  const lease = await acquireLeaseFailClosed("allowlist-notify", 330);
  if (!lease.acquired && lease.reason === "unverified") {
    return NextResponse.json({ ok: false, error: "lease_unverified" }, { status: 503 });
  }
  if (!lease.acquired) {
    return NextResponse.json({ ok: true, skipped: "lease_held" });
  }
  try {
    const result = await notifyAllowlistChanges();
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return cronFailure("allowlist-notify", error);
  } finally {
    await lease.release();
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);