// ============================================================
// buildKeylessDailyLimitResponse を export する。
// 入口: buildKeylessDailyLimitResponse。
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import { paidCheckConfigured, paidCheckRails } from "@/lib/paid-check/config";
import { buildMppSolanaChallenge } from "@/lib/paid-check/mpp-challenge";
import { keylessDailyLimitFields } from "./limit-body";
import type { LimitRefSource } from "./limit-ref";
import { overagePriceAtomic } from "./config";
import { overageExposeHeaders, overageX402Body, overageX402Headers } from "./x402-response";

export async function buildKeylessDailyLimitResponse(
  request: NextRequest,
  rateHeaders: Record<string, string>,
  refSource?: LimitRefSource,
  opts: { mpp?: boolean } = {},
): Promise<NextResponse> {
  const rails = paidCheckRails();
  // 2026-12-14: MPP を出さない口（/check）は Base のレールがあるときだけ払える（無ければ 429）。
  const mpp = opts.mpp ?? true;
  const payable = mpp ? paidCheckConfigured(rails) : rails.base !== null;
  const status = payable ? 402 : 429;
  const limitFields = keylessDailyLimitFields(payable, refSource);
  const resourceUrl = `${request.nextUrl.origin}${request.nextUrl.pathname}`;
  const amount = overagePriceAtomic();
  const headers: Record<string, string> = { ...rateHeaders, ...overageExposeHeaders() };

  if (mpp && rails.solana) {
    headers["WWW-Authenticate"] = (await buildMppSolanaChallenge(rails.solana, amount)).wwwAuthenticate;
  }

  if (rails.base) {
    const body = { ...overageX402Body(resourceUrl, rails.base.payTo), ...limitFields };
    Object.assign(headers, overageX402Headers(body));
    return NextResponse.json(body, { status, headers });
  }

  return NextResponse.json(limitFields, { status, headers });
}