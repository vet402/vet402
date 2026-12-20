import { NextRequest, NextResponse } from "next/server";
import { apiMethodNotAllowed, headFromGet } from "@/lib/api/method-not-allowed";
import { withNoindex } from "@/lib/api/public-read-robots";
import { priceReferenceBulkEnabled } from "@/lib/price-reference/config";
import { priceReferenceHiddenNotFound } from "@/lib/price-reference/hidden";

export const dynamic = "force-dynamic";

/** 有料一括時系列。本体 on かつ PRICE_REFERENCE_BULK_ENABLED が true のときだけ案内を返す（既定は無効）。 */
export async function GET(request: NextRequest) {
  if (!priceReferenceBulkEnabled()) {
    return priceReferenceHiddenNotFound(request);
  }
  return NextResponse.json(
    { error: "not_implemented", message: "Bulk export is reserved for a future paid release." },
    { status: 501, headers: withNoindex({ "Cache-Control": "no-store" }) },
  );
}

function hiddenOrMethodNotAllowed(request: NextRequest) {
  if (!priceReferenceBulkEnabled()) return priceReferenceHiddenNotFound(request);
  return apiMethodNotAllowed(["GET"]);
}

export const POST = hiddenOrMethodNotAllowed;
export const PUT = hiddenOrMethodNotAllowed;
export const PATCH = hiddenOrMethodNotAllowed;
export const DELETE = hiddenOrMethodNotAllowed;
export const OPTIONS = hiddenOrMethodNotAllowed;
export const HEAD = headFromGet(GET);
