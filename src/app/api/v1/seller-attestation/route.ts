import { NextRequest, NextResponse } from "next/server";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { publicRateLimit } from "@/lib/api/public-route";
import { publicReadOptionsResponse } from "@/lib/api/public-read-cors";
import { buildSellerAttestation } from "@/lib/seller-attestation/build";
import { parseSellerAttestationOrigin } from "@/lib/seller-attestation/origin";
import { mcpDeps } from "@/lib/mcp/deps";
import { SELLER_ATTESTATION_SIGNING_UNAVAILABLE_MESSAGE } from "@/lib/seller-attestation/unavailable";
import { errorBody } from "@/lib/api/error-body";
import { SITE_URL } from "@/lib/site-url";
import { hostOfText } from "@/lib/api/host-of-text";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: NextRequest) {
  const gate = await publicRateLimit(request, "seller-attestation", 30);
  if (!gate.ok) return gate.response;

  const url = new URL(request.url);
  const parsed = parseSellerAttestationOrigin(url.searchParams.get("origin"));
  if (!parsed) {
    return NextResponse.json(
      errorBody({ error: "invalid_request", message: "Query parameter origin is required (hostname or https URL). Example: ?origin=api.exa.ai" }),
      { status: 400, headers: gate.headers },
    );
  }

  const built = await buildSellerAttestation(parsed, mcpDeps());
  if (built.ok === false) {
    const kysHost = hostOfText(parsed.host);
    // use_instead の kys が読めないホストなら、打つと 400 になる URL を渡さず、ここで 400 にする。
    if (built.reason === "disabled" && kysHost) {
      return NextResponse.json(
        errorBody({
          error: "temporarily_unavailable",
          message: "Seller attestation is not enabled on vet402.com. Sending the request again gives the same answer. use_instead returns the public records of the same host.",
          retry: false,
          use_instead: `${SITE_URL}/api/v1/kys?host=${encodeURIComponent(kysHost)}`,
        }),
        { status: 503, headers: gate.headers },
      );
    }
    if (built.reason === "signing_unavailable") {
      return NextResponse.json(
        errorBody({ error: "temporarily_unavailable", message: SELLER_ATTESTATION_SIGNING_UNAVAILABLE_MESSAGE }),
        { status: 503, headers: gate.headers },
      );
    }
    return NextResponse.json(errorBody({ error: "invalid_request", message: "origin must be a hostname or an https URL. Example: ?origin=api.exa.ai" }), { status: 400, headers: gate.headers });
  }

  return NextResponse.json(built.attestation, {
    status: 200,
    headers: { "Cache-Control": "no-store", ...gate.headers },
  });
}

export async function OPTIONS() {
  return publicReadOptionsResponse();
}

const __disallowed = exportDisallowedMethodHandlers(["GET", "OPTIONS"]);
export const { POST, PUT, PATCH, DELETE } = __disallowed;
export const HEAD = headFromGet(GET);