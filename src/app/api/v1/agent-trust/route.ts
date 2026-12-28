import { NextRequest, NextResponse } from "next/server";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { publicRateLimit } from "@/lib/api/public-route";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { buildAgentTrustProfile } from "@/lib/protect/agent-trust-profile";
import { agentTrustProfileEnabled } from "@/lib/protect/config";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const RL_LIMIT = 30;
const RL_WINDOW_MS = 60_000;

export async function GET(request: NextRequest) {
  const gate = await publicRateLimit(request, "agent-trust", RL_LIMIT, RL_WINDOW_MS);
  if (!gate.ok) return gate.response;

  if (!agentTrustProfileEnabled()) {
    return NextResponse.json(
      { error: "agent_trust_profile_disabled" },
      { status: 403, headers: { ...gate.headers, "Cache-Control": "no-store" } },
    );
  }

  const badQuery = rejectUnknownQuery(
    request.nextUrl.searchParams,
    ["agentId", "chain", "origin", "payTo"],
    gate.headers,
    { path: null },
  );
  if (badQuery) return badQuery;

  const agentId = request.nextUrl.searchParams.get("agentId");
  const origin = request.nextUrl.searchParams.get("origin");
  const payTo = request.nextUrl.searchParams.get("payTo");
  const chain = request.nextUrl.searchParams.get("chain") ?? "eip155:8453";

  if (!agentId?.trim() && !origin?.trim() && !payTo?.trim()) {
    return NextResponse.json(
      { error: "missing_query", message: "One of agentId, origin, or payTo is required." },
      { status: 400, headers: { ...gate.headers, "Cache-Control": "no-store" } },
    );
  }

  try {
    const result = await buildAgentTrustProfile({ agentId, origin, payTo, chain });
    if ("error" in result) {
      const status =
        result.error === "agent_trust_profile_disabled"
          ? 403
          : result.error === "temporarily_unavailable" || result.error === "signing_unavailable"
            ? 503
            : result.error === "missing_query"
              ? 400
              : 400;
      return NextResponse.json(result, {
        status,
        headers: { ...gate.headers, "Cache-Control": "no-store" },
      });
    }
    return NextResponse.json(result, {
      status: 200,
      headers: { ...gate.headers, "Cache-Control": "no-store" },
    });
  } catch (error) {
    logServerErrorSafe("agent-trust", error);
    return NextResponse.json(
      { error: "temporarily_unavailable" },
      { status: 503, headers: { ...gate.headers, "Cache-Control": "no-store" } },
    );
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);