import { NextRequest, NextResponse } from "next/server";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { withNoindex } from "@/lib/api/public-read-robots";
import { priceReferenceBulkEnabled } from "@/lib/price-reference/config";

export const dynamic = "force-dynamic";

/** 有料一括時系列。PRICE_REFERENCE_BULK_ENABLED が true のときだけ案内を返す（既定は無効）。 */
export async function GET(_request: NextRequest) {
  if (!priceReferenceBulkEnabled()) {
    return NextResponse.json(
      { error: "not_available", message: "Bulk price reference is not enabled." },
      { status: 404, headers: withNoindex({ "Cache-Control": "no-store" }) },
    );
  }
  return NextResponse.json(
    { error: "not_implemented", message: "Bulk export is reserved for a future paid release." },
    { status: 501, headers: withNoindex({ "Cache-Control": "no-store" }) },
  );
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);