import { NextResponse, type NextRequest } from "next/server";
import { consumeIpRateLimit } from "@/lib/api/ip-rate-limit";
import { getClientIp } from "@/lib/api/client-ip";
import { getDb } from "@/lib/db/client";
import { rejectApproval } from "@/lib/approve/store";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { APPROVE_SIGN_PER_MIN, approveSignRateLimitKey } from "@/lib/approve/rate-limit";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const ip = getClientIp(request);
  const limited = await consumeIpRateLimit(approveSignRateLimitKey(ip), APPROVE_SIGN_PER_MIN, 60_000);
  if (!limited.allowed) {
    return NextResponse.json(
      { error: limited.unavailable ? "unavailable" : "rate_limited" },
      { status: limited.unavailable ? 503 : 429, headers: NO_STORE },
    );
  }
  const db = getDb();
  if (!db) {
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers: NO_STORE });
  }
  const result = await rejectApproval(db, id);
  if (result === "gone") {
    return NextResponse.json({ error: "not_pending" }, { status: 409, headers: NO_STORE });
  }
  return NextResponse.json({ ok: true, status: "rejected" }, { status: 200, headers: NO_STORE });
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const GET = __disallowed.GET!;
export const HEAD = __disallowed.HEAD!;
export const PUT = __disallowed.PUT!;
export const PATCH = __disallowed.PATCH!;
export const DELETE = __disallowed.DELETE!;
export const OPTIONS = __disallowed.OPTIONS!;