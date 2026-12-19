import { NextRequest, NextResponse } from "next/server";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { publicRateLimit } from "@/lib/api/public-route";
import { parentOrderRefEnabled } from "@/lib/parent-order-ref/config";
import { verifyParentOrderRef } from "@/lib/parent-order-ref/verify";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const RL_LIMIT = 60;
const RL_WINDOW_MS = 60_000;

export async function POST(request: NextRequest) {
  const gate = await publicRateLimit(request, "parent-order-ref-verify", RL_LIMIT, RL_WINDOW_MS);
  if (!gate.ok) return gate.response;

  if (!parentOrderRefEnabled()) {
    return NextResponse.json(
      { error: "parent_order_ref_disabled" },
      { status: 403, headers: { ...gate.headers, "Cache-Control": "no-store" } },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      {
        valid: false,
        reason_code: "invalid_parent_order_ref_request",
        checked_at: new Date().toISOString(),
        parent_commitment: "0x" + "00".repeat(32),
      },
      { status: 400, headers: { ...gate.headers, "Cache-Control": "no-store" } },
    );
  }

  try {
    const result = await verifyParentOrderRef(body, { ignoreEnabledGate: true });
    if ("error" in result) {
      if (result.error === "invalid_request") {
        return NextResponse.json(
          {
            valid: false,
            reason_code: "invalid_parent_order_ref_request",
            checked_at: new Date().toISOString(),
            parent_commitment:
              typeof body === "object" &&
              body !== null &&
              "parent_order_ref" in body &&
              typeof (body as { parent_order_ref?: { parent_commitment?: string } }).parent_order_ref
                ?.parent_commitment === "string"
                ? (body as { parent_order_ref: { parent_commitment: string } }).parent_order_ref
                    .parent_commitment
                : "0x" + "00".repeat(32),
          },
          { status: 400, headers: { ...gate.headers, "Cache-Control": "no-store" } },
        );
      }
      return NextResponse.json(
        { error: "parent_order_ref_disabled" },
        { status: 403, headers: { ...gate.headers, "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(result, {
      status: 200,
      headers: { ...gate.headers, "Cache-Control": "no-store" },
    });
  } catch (error) {
    logServerErrorSafe("parent-order-ref.verify", error);
    return NextResponse.json(
      { error: "temporarily_unavailable" },
      { status: 503, headers: { ...gate.headers, "Cache-Control": "no-store" } },
    );
  }
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;