import { NextRequest, NextResponse } from "next/server";
import { publicRateLimit } from "@/lib/api/public-route";
import { stampNoindex, withNoindex } from "@/lib/api/public-read-robots";
import {
  loadWeeklyClientUsage,
  parseWeeklyUsageQuery,
  WeeklyUsageNotApplied,
  WEEKLY_USAGE_NOT_APPLIED_MESSAGE,
  WEEKLY_USAGE_UNAVAILABLE_MESSAGE,
  WEEKLY_USAGE_WEEK_FUTURE_MESSAGE,
  WEEKLY_USAGE_WEEK_INVALID_MESSAGE,
} from "@/lib/api/client-usage-weekly";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

// UTC 週 1 枚の client ごとの件数（2026-12-07）。鍵なし・鍵つき・初めて使われた鍵・有料。
// 鍵の id・持ち主・UA・IP は返さない（src/lib/api/client-usage-weekly.ts）。
// 新しい表が無い DB は 503 の not_applied（どの表が無いかを missing で返す）。
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const gate = await publicRateLimit(request, "usage-weekly", 60);
  if (!gate.ok) return stampNoindex(gate.response);
  const parsed = parseWeeklyUsageQuery(request.nextUrl.searchParams.get("week"));
  if (!parsed.ok) {
    const message = parsed.error === "week_invalid" ? WEEKLY_USAGE_WEEK_INVALID_MESSAGE : WEEKLY_USAGE_WEEK_FUTURE_MESSAGE;
    return NextResponse.json({ error: parsed.error, message }, { status: 400, headers: withNoindex(gate.headers) });
  }
  try {
    const body = await loadWeeklyClientUsage(parsed);
    return NextResponse.json(body, { headers: withNoindex({ ...gate.headers, "Cache-Control": "no-store" }) });
  } catch (error) {
    if (error instanceof WeeklyUsageNotApplied || isMissingSchemaError(error)) {
      return NextResponse.json(
        {
          error: "not_applied",
          message: WEEKLY_USAGE_NOT_APPLIED_MESSAGE,
          missing: error instanceof WeeklyUsageNotApplied ? error.missing : [],
          week_start: parsed.weekStart,
        },
        { status: 503, headers: withNoindex({ ...gate.headers, "Cache-Control": "no-store" }) },
      );
    }
    logServerErrorSafe("usage.weekly", error);
    return NextResponse.json(
      { error: "unavailable", message: WEEKLY_USAGE_UNAVAILABLE_MESSAGE },
      { status: 503, headers: withNoindex(gate.headers) },
    );
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
