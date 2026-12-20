import { NextRequest, NextResponse } from "next/server";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { publicRateLimit } from "@/lib/api/public-route";
import { isBytes32Hex } from "@/lib/parent-order-ref/commitment";
import { parentOrderRefEnabled } from "@/lib/parent-order-ref/config";
import { verifyParentOrderRef } from "@/lib/parent-order-ref/verify";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const RL_LIMIT = 60;
const RL_WINDOW_MS = 60_000;

function schemaValidParentCommitment(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || !("parent_order_ref" in body)) return undefined;
  const ref = (body as { parent_order_ref?: unknown }).parent_order_ref;
  if (typeof ref !== "object" || ref === null || !("parent_commitment" in ref)) return undefined;
  const commitment = (ref as { parent_commitment?: unknown }).parent_commitment;
  return typeof commitment === "string" && isBytes32Hex(commitment) ? commitment : undefined;
}

function invalidRequestBody(body: unknown) {
  const parent_commitment = schemaValidParentCommitment(body);
  return {
    valid: false as const,
    reason_code: "invalid_parent_order_ref_request" as const,
    checked_at: new Date().toISOString(),
    ...(parent_commitment ? { parent_commitment } : {}),
  };
}

export async function POST(request: NextRequest) {
  // Flag before the IP limit: with the flag off this route answers without consuming the IP limit, so it never reads the DB.
  if (!parentOrderRefEnabled()) {
    return NextResponse.json(
      { error: "parent_order_ref_disabled" },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  const gate = await publicRateLimit(request, "parent-order-ref-verify", RL_LIMIT, RL_WINDOW_MS);
  if (!gate.ok) return gate.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(invalidRequestBody(null), {
      status: 400,
      headers: { ...gate.headers, "Cache-Control": "no-store" },
    });
  }

  try {
    const result = await verifyParentOrderRef(body, { ignoreEnabledGate: true });
    if ("error" in result) {
      if (result.error === "invalid_request") {
        return NextResponse.json(invalidRequestBody(body), {
          status: 400,
          headers: { ...gate.headers, "Cache-Control": "no-store" },
        });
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