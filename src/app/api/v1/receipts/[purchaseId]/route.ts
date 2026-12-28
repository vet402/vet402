import { NextRequest, NextResponse } from "next/server";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { publicRateLimit } from "@/lib/api/public-route";
import { withNoindex } from "@/lib/api/public-read-robots";
import { getDb } from "@/lib/db/client";
import { listPurchaseReceiptsByPurchase } from "@/lib/receipts/purchase-receipt-store";
import { PURCHASE_RECEIPT_DOCS, PURCHASE_RECEIPT_LICENSE } from "@/lib/receipts/purchase-receipt-public";
import { signedJson } from "@/lib/signing/response-signature";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { errorBody, PURCHASE_ID_MESSAGE, RECORDS_UNREADABLE_MESSAGE } from "@/lib/api/error-body";
import { parsePurchaseRef, purchaseUuidOf } from "@/lib/observatory/purchase-ref";

/**
 * GET /api/v1/receipts/{purchase_id} — 1 つの購入の受領証すべて、新しい順（A-L4 R5）。
 * 先頭が今の状態。後の受領証は supersedes で前の受領証の receipt_sha256 を指す。
 */
const RL_LIMIT = 60;
const RL_WINDOW_MS = 60_000;

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, context: { params: Promise<{ purchaseId: string }> }) {
  const gate = await publicRateLimit(request, "purchase-receipt", RL_LIMIT, RL_WINDOW_MS);
  if (!gate.ok) return gate.response;
  const headers = withNoindex(gate.headers);

  const badQuery = rejectUnknownQuery(request.nextUrl.searchParams, [], headers, { path: null });
  if (badQuery) return badQuery;

  const ref = parsePurchaseRef((await context.params).purchaseId);
  if (!ref) {
    return NextResponse.json(
      errorBody({ error: "invalid_purchase_id", message: PURCHASE_ID_MESSAGE, documentation: PURCHASE_RECEIPT_DOCS }),
      { status: 400, headers },
    );
  }
  const db = getDb();
  if (!db) return NextResponse.json(errorBody({ error: "observatory_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), { status: 503, headers });
  try {
    const purchaseId = await purchaseUuidOf(db, ref);
    const receipts = purchaseId ? await listPurchaseReceiptsByPurchase(db, purchaseId) : [];
    if (receipts === "invalid" || receipts === "missing_table" || receipts.length === 0) {
      return NextResponse.json(
        errorBody({
          error: "not_found",
          message: `vet402 has published no receipt for this purchase. ${PURCHASE_ID_MESSAGE}`,
          receipts_enabled: receipts !== "missing_table",
          documentation: PURCHASE_RECEIPT_DOCS,
        }),
        { status: 404, headers },
      );
    }
    const body = {
      purchase_id: purchaseId,
      current: receipts[0],
      history: receipts.slice(1),
      retrieved_at: new Date().toISOString(),
      license: PURCHASE_RECEIPT_LICENSE,
      documentation: PURCHASE_RECEIPT_DOCS,
    };
    return signedJson(request, body, { status: 200, headers: withNoindex({ ...gate.cacheHeaders }) });
  } catch (error) {
    logServerErrorSafe("purchase_receipts.one", error);
    return NextResponse.json(errorBody({ error: "observatory_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), { status: 503, headers });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
