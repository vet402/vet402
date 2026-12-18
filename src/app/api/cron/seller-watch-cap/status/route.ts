import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { listSellerWatchCapStatus } from "@/lib/billing/seller-watch-cap-watch";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

/** 今 8 割以上にある鍵の一覧（監視用・CRON_SECRET 必須）。鍵 id の先頭 8 桁・件数・plan・上限・段・時刻だけ。 */
export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  try {
    return NextResponse.json({ ok: true, keys: await listSellerWatchCapStatus() });
  } catch (error) {
    logServerErrorSafe("cron.seller_watch_cap.status", error);
    return NextResponse.json({ ok: false, error: "list_failed" }, { status: 500 });
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
