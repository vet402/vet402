import { NextRequest, NextResponse } from "next/server";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { publicRateLimit } from "@/lib/api/public-route";
import { withNoindex } from "@/lib/api/public-read-robots";
import { getDb } from "@/lib/db/client";
import { isHttpsAbsoluteUrl } from "@/lib/mcp/schemas";
import { listPurchaseReceiptsByUrl, parseReceiptListLimit } from "@/lib/receipts/purchase-receipt-store";
import { PURCHASE_RECEIPT_DOCS, PURCHASE_RECEIPT_LICENSE } from "@/lib/receipts/purchase-receipt-public";
import { signedJson } from "@/lib/signing/response-signature";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { errorBody, RECORDS_UNREADABLE_MESSAGE } from "@/lib/api/error-body";
import { completeHttpsUrl } from "@/lib/ids/url-text";

/**
 * GET /api/v1/receipts?url=<https URL>&limit=<1..100> — その URL の購入受領証 purchase_receipt.v1、新しい順（A-L4 R5）。
 * 鍵なし・無料。受領証の形と検証は /docs/receipts。
 */
const RL_LIMIT = 30;
const RL_WINDOW_MS = 60_000;

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const gate = await publicRateLimit(request, "purchase-receipts", RL_LIMIT, RL_WINDOW_MS);
  if (!gate.ok) return gate.response;
  const headers = withNoindex(gate.headers);

  const badQuery = rejectUnknownQuery(request.nextUrl.searchParams, ["url", "limit"], headers, {
    path: "/api/v1/receipts",
    accepts: (q) => isHttpsAbsoluteUrl(q.get("url") ?? "") && parseReceiptListLimit(q.get("limit")) !== "invalid",
  });
  if (badQuery) return badQuery;

  const urlSent = request.nextUrl.searchParams.get("url");
  // GET /api/v1/check と同じ読み方: https:// の無いホスト名始まりは補う。
  const url = urlSent === null ? null : completeHttpsUrl(urlSent);
  if (!url || !isHttpsAbsoluteUrl(url)) {
    return NextResponse.json(
      errorBody({ error: "invalid_url", message: "url must be an absolute https URL. Example: ?url=https%3A%2F%2Fapi.exa.ai%2Fsearch", documentation: PURCHASE_RECEIPT_DOCS }),
      { status: 400, headers },
    );
  }
  const limit = parseReceiptListLimit(request.nextUrl.searchParams.get("limit"));
  if (limit === "invalid") {
    return NextResponse.json(errorBody({ error: "invalid_limit", message: "limit must be a whole number from 1 to 100. Example: limit=20", documentation: PURCHASE_RECEIPT_DOCS }), { status: 400, headers });
  }

  const db = getDb();
  if (!db) return NextResponse.json(errorBody({ error: "observatory_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), { status: 503, headers });
  try {
    const receipts = await listPurchaseReceiptsByUrl(db, url, limit);
    const body = {
      url,
      receipts: receipts === "missing_table" ? [] : receipts,
      receipts_enabled: receipts !== "missing_table",
      count: receipts === "missing_table" ? 0 : receipts.length,
      retrieved_at: new Date().toISOString(),
      license: PURCHASE_RECEIPT_LICENSE,
      documentation: PURCHASE_RECEIPT_DOCS,
    };
    return signedJson(request, body, { status: 200, headers: withNoindex({ ...gate.cacheHeaders }) });
  } catch (error) {
    logServerErrorSafe("purchase_receipts.list", error);
    return NextResponse.json(errorBody({ error: "observatory_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), { status: 503, headers });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
