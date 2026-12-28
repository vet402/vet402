import { NextRequest, NextResponse } from "next/server";
import { errorBody } from "@/lib/api/error-body";
import { authorizeCron } from "@/lib/cron/auth";
import { acquireLeaseFailClosed } from "@/lib/cron/lease-fail-closed";
import { coverageLimits } from "@/lib/observatory/l1-coverage";
import { runL1Batch } from "@/lib/observatory/l1-runner";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

// 2026-12-28: 届いた記録が 30 日の窓から出る前に買い直す専用の回（l1-coverage.ts）。環境変数が無ければ DB もリースも触らない。
// 毎日のバッチと同じリース "l1-purchase" を取る: 重なった回はどちらかが何も買わずに 409 で返る。
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json(errorBody({ error: "forbidden", message: "Send Authorization: Bearer with the cron secret." }), { status: 403 });
  }
  if (coverageLimits() === null) {
    return NextResponse.json({ ok: true, skipped: "coverage_off" });
  }
  const lease = await acquireLeaseFailClosed("l1-purchase", 330);
  if (!lease.acquired && lease.reason === "unverified") {
    return NextResponse.json({ ok: false, ...errorBody({ error: "lease_unverified", message: "The purchase lease could not be read, so nothing ran. Try again later." }) }, { status: 503 });
  }
  if (!lease.acquired) {
    return NextResponse.json({ ok: true, skipped: "already_running" }, { status: 409 });
  }
  try {
    const summary = await runL1Batch({ onlyCoverage: true });
    // 候補を読めなかった回を成功に見せない。
    const failed = summary.coverage?.readFailed === true;
    return NextResponse.json({ ok: !failed, ...summary }, { status: failed ? 500 : 200 });
  } catch (error) {
    logServerErrorSafe("cron.l1-coverage", error);
    return NextResponse.json({ ok: false, ...errorBody({ error: "l1_coverage_failed", message: "The run stopped on an error. The server log has the cause." }) }, { status: 500 });
  } finally {
    await lease.release();
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
