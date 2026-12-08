import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { acquireLeaseFailClosed } from "@/lib/cron/lease-fail-closed";
import { runAsyncResultFollow } from "@/lib/observatory/async-result-follow";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

// 2026-12-08: 支払いの後に 202 を返した購入の結果を、本文にある結果の URL へ支払いなしの GET で取りに行き、
// raw_response_meta.asyncResult に書く（async-result-follow.ts）。署名・支払い・購入はしない。
// 止めるスイッチは runtime_flags.l1_async_result_follow（enabled = true のときだけ走る・既定は止まっている）。
// 購入のリース "l1-purchase" は取らない（支払いの定時処理と待ち合わせない）。自分のリースで二重起動だけを防ぐ。
// 最悪の所要: 12 行 × 10 秒 = 120 秒 < maxDuration 300 秒。
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const lease = await acquireLeaseFailClosed("l1-async-follow", 330);
  if (!lease.acquired && lease.reason === "unverified") {
    return NextResponse.json({ ok: false, error: "lease_unverified" }, { status: 503 });
  }
  if (!lease.acquired) {
    return NextResponse.json({ ok: true, skipped: "already_running" }, { status: 409 });
  }
  try {
    const summary = await runAsyncResultFollow();
    return NextResponse.json({ ok: true, ...summary });
  } catch (error) {
    logServerErrorSafe("cron.l1-async-follow", error);
    return NextResponse.json({ ok: false, error: "l1_async_follow_failed" }, { status: 500 });
  } finally {
    await lease.release();
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
