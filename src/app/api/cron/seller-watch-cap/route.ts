import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import {
  formatSellerWatchCapNotice,
  runSellerWatchCapWatch,
  type SellerWatchCapDeps,
} from "@/lib/billing/seller-watch-cap-watch";
import { logServerErrorSafe, logServerInfoSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

// 売り手の通知の登録が plan の上限の 8 割・上限に届いた鍵を、1 日 1 回 運営に非公開で知らせる（2026-12-14）。
// 知らせは鍵 id の先頭 8 桁・件数・plan・上限だけ。同じ鍵の同じ段は 1 回だけ（lib の説明を参照）。
// 知らせはこの回のログと応答、そして /api/cron/seller-watch-cap/status（CRON_SECRET）に残る。
export const maxDuration = 60;

export async function handleSellerWatchCapCron(
  request: NextRequest,
  deps: SellerWatchCapDeps = {},
): Promise<NextResponse> {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  try {
    const summary = await runSellerWatchCapWatch(deps);
    for (const n of summary.notices) logServerInfoSafe("cron.seller_watch_cap", formatSellerWatchCapNotice(n));
    return NextResponse.json({ ok: true, ...summary });
  } catch (error) {
    logServerErrorSafe("cron.seller_watch_cap", error);
    return NextResponse.json({ ok: false, error: "seller_watch_cap_failed" }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  return handleSellerWatchCapCron(request);
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
