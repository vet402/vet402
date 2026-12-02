import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { getDb } from "@/lib/db/client";
import { isValidBlindSaltsDay, readBlindSaltsForDay } from "@/lib/observatory/blind-salts";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

const RL_LIMIT = 30;
const RL_WINDOW_MS = 60_000;

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`observatory-blind-salts:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const headers = ipRateLimitHeaders(limited);
  if (!limited.allowed) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429, headers });
  }
  const day = request.nextUrl.searchParams.get("day") ?? "";
  if (!isValidBlindSaltsDay(day)) {
    return NextResponse.json({ error: "invalid_day", message: "day is required. Use YYYY-MM-DD." }, { status: 400, headers });
  }
  const db = getDb();
  if (!db) return NextResponse.json({ error: "observatory_unavailable" }, { status: 503, headers });
  try {
    const body = await readBlindSaltsForDay(db, day);
    return NextResponse.json(body, {
      status: 200,
      headers: { ...headers, "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600" },
    });
  } catch (error) {
    logServerErrorSafe("observatory-blind-salts", error);
    return NextResponse.json({ error: "internal_error" }, { status: 500, headers });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);