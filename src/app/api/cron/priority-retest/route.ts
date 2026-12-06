import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { acquireLeaseFailClosed } from "@/lib/cron/lease-fail-closed";
import { PRIORITY_RETEST_PRICED, runPriorityRetest } from "@/lib/observatory/priority-retest";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

// 2026-12-06（SAFE_PAY C3）: 有料の優先測り直しの申し込みを、L0 は 1 時間以内、L1 は 24 時間以内に回す。
// PRIORITY_RETEST_PRICED が false の間は DB もリースも触らずに返す（値付けと決済の口はオーナー承認の後）。
// L1 は毎日のバッチと同じリース "l1-purchase" を取る（同じ出品を二重に買わない）。
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  if (!PRIORITY_RETEST_PRICED) {
    return NextResponse.json({ ok: true, skipped: "not_priced" });
  }
  const lease = await acquireLeaseFailClosed("l1-purchase", 330);
  if (!lease.acquired && lease.reason === "unverified") {
    return NextResponse.json({ ok: false, error: "lease_unverified" }, { status: 503 });
  }
  if (!lease.acquired) {
    return NextResponse.json({ ok: true, skipped: "already_running" }, { status: 409 });
  }
  try {
    const summary = await runPriorityRetest();
    return NextResponse.json({ ok: true, ...summary });
  } catch (error) {
    logServerErrorSafe("cron.priority-retest", error);
    return NextResponse.json({ ok: false, error: "priority_retest_failed" }, { status: 500 });
  } finally {
    await lease.release();
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
