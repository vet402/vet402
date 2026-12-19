import { NextResponse } from "next/server";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { buildRevokedAttestationsDocument } from "@/lib/seller-attestation/revocation-list";

export const dynamic = "force-dynamic";

export async function GET() {
  const doc = buildRevokedAttestationsDocument();
  if (!doc) {
    return NextResponse.json(
      { error: "temporarily_unavailable", message: "Revocation list could not be signed." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  return NextResponse.json(doc, {
    headers: {
      "Cache-Control": "public, max-age=300",
    },
  });
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);