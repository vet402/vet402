import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { cronFailure } from "@/lib/cron/failure";
import { scanWatchlist } from "@/lib/watchlist";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

// N-15 — the monitoring heartbeat. Same engine, same fail-closed rules as a
// live lookup; webhooks fire only on verdict changes.
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  // 2026-09-04 監査 D・P1: lib の throw が理由なしの Next 既定 500 になっていた。
  // 理由をログへ残し、{ ok:false, error } を 500 で返す（cron は CRON_SECRET 越しの運用面）。
  try {
    const asked = Number(request.nextUrl.searchParams.get("limit"));
    const limit = Number.isInteger(asked) && asked > 0 ? asked : undefined;
    const result = await scanWatchlist(limit);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return cronFailure("watchlist-scan", error);
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
