import { NextResponse, type NextRequest } from "next/server";
import { consumeIpRateLimit } from "@/lib/api/ip-rate-limit";
import { getClientIp } from "@/lib/api/client-ip";
import { getDb } from "@/lib/db/client";
import { handleApprovalSign } from "@/lib/approve/handle-sign";
import { readUsdcAnswer } from "@/lib/approve/usdc-accepts";
import { readApprovalWalletCode } from "@/lib/approve/wallet-code";
import { validateApprovePostOrigin } from "@/lib/approve/origin";
import { APPROVE_SIGN_PER_MIN, approveSignRateLimitKey } from "@/lib/approve/rate-limit";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  if (!validateApprovePostOrigin(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403, headers: NO_STORE });
  }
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
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_body" }, { status: 400, headers: NO_STORE });
  }
  try {
    const result = await handleApprovalSign(db, id, body, { readWalletCode: readApprovalWalletCode, readUsdcAnswer: (auth, signature, chain) => readUsdcAnswer(auth, signature, { chain }) });
    return NextResponse.json({ ok: result.code === "approved", code: result.code }, { status: result.status, headers: NO_STORE });
  } catch (error) {
    logServerErrorSafe("approve.sign", error);
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers: NO_STORE });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const GET = __disallowed.GET!;
export const HEAD = __disallowed.HEAD!;
export const PUT = __disallowed.PUT!;
export const PATCH = __disallowed.PATCH!;
export const DELETE = __disallowed.DELETE!;
export const OPTIONS = __disallowed.OPTIONS!;