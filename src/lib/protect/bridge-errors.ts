import { NextResponse } from "next/server";

export type BridgeErrorCode =
  | "E_BAD_REQUEST"
  | "E_UNAUTHORIZED"
  | "E_SIGNATURE"
  | "E_IDEMPOTENCY_CONFLICT"
  | "E_RATE_LIMITED"
  | "E_PAYLOAD_TOO_LARGE"
  | "E_BRIDGE_UNAVAILABLE"
  | "E_INVALID_DECLARATION"
  | "E_QUOTE_EXPIRED";

export function bridgeErrorResponse(
  status: number,
  code: BridgeErrorCode,
  message: string,
  extraHeaders?: Record<string, string>,
): NextResponse {
  return NextResponse.json(
    { code, message },
    { status, headers: { "Cache-Control": "no-store", ...extraHeaders } },
  );
}