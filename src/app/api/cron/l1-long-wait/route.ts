import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { acquireLeaseFailClosed } from "@/lib/cron/lease-fail-closed";
import { L1_LONG_WAIT_SELLERS } from "@/lib/observatory/l1-long-wait-sellers";
import { runL1LongWait } from "@/lib/observatory/l1-long-wait";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

// 2026-12-06（SAFE_PAY C1）: 長い待ちを許す売り手（l1-long-wait-sellers.ts）だけを、1 回 2 件まで、
// 支払い付きの待ち 60 秒で買う。毎日の L1 バッチの予算と待ちは変えない。
// 予算 190 秒 + 1 件の最悪 103 秒 = 293 秒 < maxDuration 300 秒（l1-long-wait.ts）。
// 毎日のバッチと同じリース "l1-purchase" を取る: 重なると同じ出品を二重に買いうるので、どちらかが待つ。
// 手で起動するときも同じ（Authorization: Bearer $CRON_SECRET の GET）。
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  // 一覧が空なら DB もリースも触らない。
  if (L1_LONG_WAIT_SELLERS.length === 0) {
    return NextResponse.json({ ok: true, skipped: "empty_list", listed: 0 });
  }
  const lease = await acquireLeaseFailClosed("l1-purchase", 330);
  if (!lease.acquired && lease.reason === "unverified") {
    return NextResponse.json({ ok: false, error: "lease_unverified" }, { status: 503 });
  }
  if (!lease.acquired) {
    return NextResponse.json({ ok: true, skipped: "already_running" }, { status: 409 });
  }
  try {
    const summary = await runL1LongWait();
    return NextResponse.json({ ok: true, ...summary });
  } catch (error) {
    logServerErrorSafe("cron.l1-long-wait", error);
    return NextResponse.json({ ok: false, error: "l1_long_wait_failed" }, { status: 500 });
  } finally {
    await lease.release();
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
