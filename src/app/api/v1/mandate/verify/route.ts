import { NextRequest, NextResponse } from "next/server";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { publicRateLimit } from "@/lib/api/public-route";
import { mandateVerifyEnabled } from "@/lib/mandate/config";
import { verifyMandate } from "@/lib/mandate/verify";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Same cap as other public POSTs (MCP, presign, protect-bridge): 64 KiB. */
export const MANDATE_VERIFY_MAX_BODY_BYTES = 64 * 1024;

const RL_LIMIT = 60;
const RL_WINDOW_MS = 60_000;

async function readBodyCapped(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MANDATE_VERIFY_MAX_BODY_BYTES) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MANDATE_VERIFY_MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export async function POST(request: NextRequest) {
  const text = await readBodyCapped(request);
  if (text === null) {
    return NextResponse.json(
      { error: "body_too_large" },
      { status: 413, headers: { "Cache-Control": "no-store" } },
    );
  }

  // Flag before the IP limit: with the flag off this route answers without consuming the IP limit, so it never reads the DB.
  if (!mandateVerifyEnabled()) {
    return NextResponse.json(
      { error: "mandate_verify_disabled" },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  const gate = await publicRateLimit(request, "mandate-verify", RL_LIMIT, RL_WINDOW_MS);
  if (!gate.ok) return gate.response;

  let body: unknown;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    return NextResponse.json(
      { error: "invalid_mandate_input" },
      { status: 400, headers: { ...gate.headers, "Cache-Control": "no-store" } },
    );
  }

  try {
    const result = await verifyMandate(body);
    if ("error" in result) {
      return NextResponse.json(
        { error: "invalid_mandate_input" },
        { status: 400, headers: { ...gate.headers, "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(result, {
      status: 200,
      headers: { ...gate.headers, "Cache-Control": "no-store" },
    });
  } catch (error) {
    logServerErrorSafe("mandate.verify", error);
    return NextResponse.json(
      { error: "temporarily_unavailable" },
      { status: 503, headers: { ...gate.headers, "Cache-Control": "no-store" } },
    );
  }
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
