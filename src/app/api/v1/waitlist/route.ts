import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { getDb } from "@/lib/db/client";
import { waitlistEntries } from "@/lib/db/schema";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { WAITLIST_ASK_AGAIN, WAITLIST_ONE_PER_ADDRESS } from "@/lib/waitlist/copy";
import { cleanUtmSource, isWaitlistInterest, packWaitlistNote, readWaitlistHost } from "@/lib/waitlist/input";

/**
 * POST /api/v1/waitlist — 有償面の意思表明の受け皿（C11）。
 * 保存するだけ。確認メールも営業メールも送らない（外部送信は承認事項で、
 * 課金の開始は docs/economic-capture-design.md §5 の関門を通ってから）。
 * ここにあるのは「需要が実在するか」を数える器で、それ以上ではない。
 */

const RL_LIMIT = 5;
const RL_WINDOW_MS = 60_000;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

// 2026-09-02 監査: 静的化された route handler が prerender から古い判定を返すのを防ぐ（09c1fa0 と同じ欠陥）。
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`waitlist:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const perCaller = ipRateLimitHeaders(limited);
  if (!limited.allowed) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: perCaller });
  }
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400, headers: perCaller });
  }
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const interest = typeof body.interest === "string" ? body.interest : "";
  const hostRead = readWaitlistHost(body);
  // 2026-12-04: a free re-measure request must name the listing host.
  // 2026-12-05: a seller watch request names the seller host too.
  const missingRetestHost =
    (interest === "seller_retest" || interest === "seller_watch") && hostRead.ok && hostRead.host === null;
  if (!EMAIL_RE.test(email) || !isWaitlistInterest(interest) || !hostRead.ok || missingRetestHost) {
    return NextResponse.json({ error: "invalid_input" }, { status: 400, headers: perCaller });
  }
  // 2026-12-07: where the sign-up came from (e.g. utm_source=elizaos-plugin). A bad tag is dropped, not refused.
  const note = packWaitlistNote(
    hostRead.host,
    typeof body.note === "string" ? body.note : null,
    cleanUtmSource(body.utm_source),
  );
  const db = getDb();
  if (!db) {
    return NextResponse.json({ error: "waitlist_unavailable" }, { status: 503, headers: perCaller });
  }
  try {
    await db
      .insert(waitlistEntries)
      .values({ email, interest, note })
      .onConflictDoNothing();
    return NextResponse.json(
      {
        ok: true,
        note: `Received. ${WAITLIST_ONE_PER_ADDRESS} ${WAITLIST_ASK_AGAIN} No emails are sent from this list until you hear from a human.`,
      },
      { status: 201, headers: perCaller },
    );
  } catch (error) {
    logServerErrorSafe("waitlist", error);
    return NextResponse.json({ error: "waitlist_unavailable" }, { status: 503, headers: perCaller });
  }
}
const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
