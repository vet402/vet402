import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { submitDispute } from "@/lib/observatory/disputes";
import { TRADE_ID_RE } from "@/lib/observatory/trade-dispute";
import { getTradeDisputeStore, publicJsonForTrade } from "@/lib/observatory/trade-dispute-store";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { errorBody, RATE_LIMITED_MESSAGE, RECORDS_UNREADABLE_MESSAGE } from "@/lib/api/error-body";

export const dynamic = "force-dynamic";

const DISPUTE_REFUSED_MESSAGE =
  "The dispute was not recorded. error names the reason. Send endpointId (the observatory_id uuid), subject, reason, issued (ISO 8601), address (the payTo wallet of the listing) and signature (EIP-191, by that wallet).";

const RL_LIMIT = 5;
const RL_WINDOW_MS = 60_000;

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`disputes-read:${ip}`, 60, RL_WINDOW_MS);
  const perCaller = ipRateLimitHeaders(limited);
  if (!limited.allowed) {
    return NextResponse.json(errorBody({ error: "rate_limited", message: RATE_LIMITED_MESSAGE }), { status: 429, headers: perCaller });
  }

  if (request.nextUrl.searchParams.has("purchaseId")) {
    return NextResponse.json(errorBody({ error: "invalid_request", message: "purchaseId is not read here. Send tradeId, 0x followed by 64 lowercase hex characters." }), { status: 400, headers: perCaller });
  }

  const tradeId = request.nextUrl.searchParams.get("tradeId")?.trim().toLowerCase() ?? "";
  if (!TRADE_ID_RE.test(tradeId)) {
    return NextResponse.json(errorBody({ error: "invalid_request", message: "tradeId must be 0x followed by 64 hex characters. Example: ?tradeId=0xabababababababababababababababababababababababababababababababab" }), { status: 400, headers: perCaller });
  }

  const store = getTradeDisputeStore();
  if (!store) {
    return NextResponse.json(errorBody({ error: "disputes_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), { status: 503, headers: perCaller });
  }

  try {
    const body = await publicJsonForTrade(store, tradeId);
    if (!body) {
      return NextResponse.json(errorBody({ error: "not_found", message: "vet402 has no dispute on record for this tradeId. This route covers Protect trades. For the record of a seller, call GET https://vet402.com/api/v1/kys?host=<host>." }), { status: 404, headers: perCaller });
    }
    return NextResponse.json(body, { status: 200, headers: perCaller });
  } catch (error) {
    if ((error as { code?: string }).code === "disputes_unavailable" || isMissingSchemaError(error)) {
      return NextResponse.json(errorBody({ error: "disputes_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), { status: 503, headers: perCaller });
    }
    logServerErrorSafe("disputes-get", error);
    return NextResponse.json(errorBody({ error: "disputes_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), { status: 503, headers: perCaller });
  }
}

export async function POST(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`disputes:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const perCaller = ipRateLimitHeaders(limited);
  if (!limited.allowed) {
    return NextResponse.json(errorBody({ error: "rate_limited", message: RATE_LIMITED_MESSAGE }), { status: 429, headers: perCaller });
  }
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(errorBody({ error: "invalid_json", message: "The body must be a JSON object with endpointId, subject, reason, issued, address and signature." }), { status: 400, headers: perCaller });
  }
  try {
    const result = await submitDispute({
      endpointId: typeof body.endpointId === "string" ? body.endpointId : "",
      subject: typeof body.subject === "string" ? body.subject : "",
      reason: typeof body.reason === "string" ? body.reason : "",
      issued: typeof body.issued === "string" ? body.issued : "",
      address: typeof body.address === "string" ? body.address : "",
      signature: typeof body.signature === "string" ? body.signature : "",
    });
    if (!result.ok) {
      const status =
        result.reason === "endpoint_not_found"
          ? 404
          : result.reason === "not_payto_signer"
            ? 403
            : result.reason === "db_unavailable"
              ? 503
              : result.reason === "replayed"
                ? 409
                : 400;
      return NextResponse.json(
        errorBody({ error: result.reason, message: DISPUTE_REFUSED_MESSAGE }),
        { status, headers: perCaller },
      );
    }
    return NextResponse.json(
      {
        ok: true,
        id: result.id,
        remeasureVerdict: result.remeasureVerdict,
        note: "Re-measured through the normal publication gate. Records are never deleted on dispute — corrections publish with the same weight.",
      },
      { status: 201, headers: perCaller },
    );
  } catch (error) {
    logServerErrorSafe("disputes", error);
    return NextResponse.json(errorBody({ error: "disputes_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), { status: 503, headers: perCaller });
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET", "POST"]);
export const { PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
