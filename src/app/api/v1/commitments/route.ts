import { NextRequest, NextResponse } from "next/server";
import { signedJson } from "@/lib/signing/response-signature";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders, sharedCacheRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import {
  COMMITMENTS_CANON,
  COMMITMENTS_CANONICALIZATION,
  COMMITMENTS_HASH_ALGORITHM,
  commitmentsCanonicalJson,
  commitmentsHash,
} from "@/lib/commitments/commitments-canon";
import { COMMITMENTS_ANCHOR_SCHEDULE_UTC, commitmentsHistoryWithAnchors } from "@/lib/commitments/commitments-anchors";
import {
  COMMITMENTS_ANCHOR_SIGNER,
  COMMITMENTS_CANONICAL_URL,
  COMMITMENTS_CHANGE_RULE,
  COMMITMENTS_FINGERPRINT_INTRO,
  commitmentsCalldataFormat,
  commitmentsVerifySteps,
} from "@/lib/commitments/commitments-copy";
import { ANCHOR_BASE_CHAIN_ID } from "@/lib/observatory/anchor-base";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

/**
 * GET /api/v1/commitments — /commitments の基準の正規化 JSON・指紋（sha256）・Base の錨定・過去の指紋（2026-12-07）。
 * ?format=canonical は指紋を取るバイト列そのもの（末尾に改行なし）。
 */

const RL_LIMIT = 30;
const RL_WINDOW_MS = 60_000;

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`commitments:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const perCaller = ipRateLimitHeaders(limited);
  const shared = sharedCacheRateLimitHeaders(limited);
  if (!limited.allowed) {
    return signedJson(request, { error: "rate_limited" }, { status: 429, headers: perCaller });
  }
  const canonicalJson = commitmentsCanonicalJson();
  const hash = commitmentsHash();
  if (request.nextUrl.searchParams.get("format") === "canonical") {
    return new NextResponse(canonicalJson, {
      status: 200,
      headers: {
        ...shared,
        "Content-Type": "application/json; charset=utf-8",
        "x-vet402-commitments-sha256": hash,
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
      },
    });
  }
  const { rows, anchorsReadable } = await commitmentsHistoryWithAnchors();
  const current = rows.find((r) => r.hash === hash) ?? null;
  const firstAnchor = current?.firstAnchor ?? null;
  const retrievedAt = new Date().toISOString();
  return signedJson(
    request,
    {
      hash,
      algorithm: COMMITMENTS_HASH_ALGORITHM,
      canonicalization: COMMITMENTS_CANONICALIZATION,
      canonicalUrl: COMMITMENTS_CANONICAL_URL,
      canonicalJson,
      commitments: COMMITMENTS_CANON,
      firstAnchor,
      anchor: {
        chainId: ANCHOR_BASE_CHAIN_ID,
        signer: COMMITMENTS_ANCHOR_SIGNER,
        calldata: commitmentsCalldataFormat(),
        scheduleUtc: `daily at ${COMMITMENTS_ANCHOR_SCHEDULE_UTC}`,
        readable: anchorsReadable,
      },
      history: rows,
      about: COMMITMENTS_FINGERPRINT_INTRO,
      changes: COMMITMENTS_CHANGE_RULE,
      verify: commitmentsVerifySteps(hash, firstAnchor?.txHash ?? null),
      humanReadable: "https://vet402.com/commitments",
      retrievedAt,
    },
    {
      status: 200,
      headers: {
        ...shared,
        // 錨定が読めなかった応答は共有キャッシュに残さない（読めた応答だけを 5 分持つ）。
        "Cache-Control": anchorsReadable ? "public, s-maxage=300, stale-while-revalidate=600" : "no-store",
      },
    },
  );
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
