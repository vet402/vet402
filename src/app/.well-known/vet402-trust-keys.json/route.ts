import { NextResponse } from "next/server";
import { getResponseSigningJwks } from "@/lib/signing/response-signature";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

export const dynamic = "force-dynamic";

/**
 * The keys of vet402-keys.json, each with the two names the frozen bridge contract reads: keyId (= kid) and publicKey
 * (0x and the raw 32 bytes in hex). The JWK fields stay for readers that use them.
 */
export async function GET() {
  const keys = getResponseSigningJwks().keys.map((k) => ({
    ...k,
    keyId: k.kid,
    publicKey: `0x${Buffer.from(k.x, "base64url").toString("hex")}`,
  }));
  return NextResponse.json({ keys }, {
    headers: {
      "Cache-Control": "public, max-age=300",
    },
  });
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);