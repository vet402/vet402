import { NextResponse, type NextRequest } from "next/server";
import { consumeIpRateLimit } from "@/lib/api/ip-rate-limit";
import { getClientIp } from "@/lib/api/client-ip";
import { getDb } from "@/lib/db/client";
import { handleApprovalWalletCheck } from "@/lib/approve/handle-wallet-check";
import { validateApprovePostOrigin } from "@/lib/approve/origin";
import { APPROVE_SIGN_PER_MIN, approveSignRateLimitKey } from "@/lib/approve/rate-limit";
import { readBaseWalletCode } from "@/lib/approve/wallet-code";
import { defaultPayerUsdcBalance } from "@/lib/observatory/payer-funds";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

// 承認ページが署名を求める前に、つないだ財布のコードを Base で読む（J2 #7）。
// 表に無い委任先に EIP-7702 で委任した財布とコントラクトの財布は、理由を付けて 422 で止める。読めなければ 503 で止める。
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
    const result = await handleApprovalWalletCheck(db, id, body, {
      readWalletCode: readBaseWalletCode,
      readUsdcBalance: (owner) => defaultPayerUsdcBalance({ chain: "base", owner }),
    });
    return NextResponse.json(
      {
        ok: result.status === 200,
        code: result.code,
        ...(result.reason ? { reason: result.reason } : {}),
        ...(result.status === 200 ? { server_time: result.server_time, funded: result.funded ?? null } : {}),
      },
      { status: result.status, headers: NO_STORE },
    );
  } catch (error) {
    logServerErrorSafe("approve.wallet_check", error);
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
