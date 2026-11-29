import { NextRequest, NextResponse } from "next/server";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { publicRateLimit } from "@/lib/api/public-route";
import { withNoindex } from "@/lib/api/public-read-robots";
import { getDb } from "@/lib/db/client";
import {
  buildErc8183Evaluation,
  buildKlerosEvidence,
  parseEvidencePurchaseId,
  readPurchaseForEvidencePack,
} from "@/lib/observatory/evidence-pack";
import { signedJson } from "@/lib/signing/response-signature";
import { SITE_URL } from "@/lib/site-url";
import { logServerErrorSafe } from "@/lib/util/log-safe";

const ALLOWED_QUERY = ["format"] as const;
const RL_LIMIT = 60;
const RL_WINDOW_MS = 60_000;

export const dynamic = "force-dynamic";

function rejectUnknownQuery(searchParams: URLSearchParams, headers: Record<string, string>): NextResponse | null {
  for (const key of searchParams.keys()) {
    if (!(ALLOWED_QUERY as readonly string[]).includes(key)) {
      return NextResponse.json({ error: "invalid_query", allowed: [...ALLOWED_QUERY] }, { status: 400, headers });
    }
  }
  return null;
}

export async function GET(request: NextRequest, context: { params: Promise<{ purchaseId: string }> }) {
  const gate = await publicRateLimit(request, "evidence-pack", RL_LIMIT, RL_WINDOW_MS);
  if (!gate.ok) return gate.response;

  const badQuery = rejectUnknownQuery(request.nextUrl.searchParams, gate.headers);
  if (badQuery) return badQuery;

  const { purchaseId: rawId } = await context.params;
  const purchaseId = parseEvidencePurchaseId(rawId);
  if (!purchaseId) {
    return NextResponse.json({ error: "invalid_purchase_id" }, { status: 400, headers: gate.headers });
  }

  const format = (request.nextUrl.searchParams.get("format") ?? "default").trim().toLowerCase();
  if (format !== "default" && format !== "kleros" && format !== "erc8183") {
    return NextResponse.json(
      { error: "invalid_query", allowed: ["format", "default", "kleros", "erc8183"] },
      { status: 400, headers: gate.headers },
    );
  }

  const db = getDb();
  if (!db) {
    return NextResponse.json({ error: "observatory_unavailable" }, { status: 503, headers: gate.headers });
  }

  try {
    const pack = await readPurchaseForEvidencePack(db, purchaseId);
    if (!pack) {
      return NextResponse.json({ error: "not_found" }, { status: 404, headers: gate.headers });
    }

    // SITE_URL, not the request's Host header: the signed body must not carry a caller-chosen origin.
    const fileUri = `${SITE_URL}/api/v1/evidence/${purchaseId}`;

    const body =
      format === "kleros"
        ? buildKlerosEvidence(pack, fileUri)
        : format === "erc8183"
          ? buildErc8183Evaluation(pack, fileUri)
          : pack;

    return signedJson(request, body, {
      status: 200,
      headers: withNoindex({
        ...gate.cacheHeaders,
        "content-type": "application/json; charset=utf-8",
      }),
    });
  } catch (error) {
    logServerErrorSafe("evidence_pack", error);
    return NextResponse.json({ error: "observatory_unavailable" }, { status: 503, headers: gate.headers });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);