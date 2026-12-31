import { NextRequest, NextResponse } from "next/server";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { publicRateLimit } from "@/lib/api/public-route";
import { withNoindex } from "@/lib/api/public-read-robots";
import { getDb } from "@/lib/db/client";
import { INCLUSION_PROOF_RULE, merkleRootLineFromDay } from "@/lib/receipts/inclusion-proof";
import { readInclusionProof } from "@/lib/receipts/inclusion-proof-store";
import { PURCHASE_RECEIPT_DOCS, PURCHASE_RECEIPT_JWKS_URL, PURCHASE_RECEIPT_LICENSE } from "@/lib/receipts/purchase-receipt-public";
import { signedJson } from "@/lib/signing/response-signature";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { errorBody, PURCHASE_ID_MESSAGE, RECORDS_UNREADABLE_MESSAGE } from "@/lib/api/error-body";
import { parsePurchaseRef, purchaseUuidOf } from "@/lib/observatory/purchase-ref";

/**
 * GET /api/v1/receipts/{purchase_id}/proof — 今の受領証が、その発行日に封印した日次 root の
 * merkle-root:v1:<root> に入っていることの証明（2026-12-08 唸らせる案 ③・段1）。
 * 規則は src/lib/receipts/inclusion-proof.ts。手元の検算は cli/verify-proof.ts。
 */
const RL_LIMIT = 30;
const RL_WINDOW_MS = 60_000;
const SITE = "https://vet402.com";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, context: { params: Promise<{ purchaseId: string }> }) {
  const gate = await publicRateLimit(request, "purchase-receipt-proof", RL_LIMIT, RL_WINDOW_MS);
  if (!gate.ok) return gate.response;
  const headers = withNoindex(gate.headers);

  const badQuery = rejectUnknownQuery(request.nextUrl.searchParams, ["receipt_sha256"], headers, { path: null });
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
    // ?receipt_sha256= で、前の版を含むその受領証の証明（手元の写しと照らす人のため）。無ければ今の受領証。
    const purchaseId = await purchaseUuidOf(db, ref);
    const out: Awaited<ReturnType<typeof readInclusionProof>> = purchaseId
      ? await readInclusionProof(db, purchaseId, request.nextUrl.searchParams.get("receipt_sha256"))
      : { status: "not_found", receiptsEnabled: true };
    switch (out.status) {
      case "invalid":
        return NextResponse.json(
          errorBody({ error: "invalid_purchase_id", message: "purchase_id must be a uuid and receipt_sha256 64 lowercase hex.", documentation: PURCHASE_RECEIPT_DOCS }),
          { status: 400, headers },
        );
      case "not_found":
        return NextResponse.json(
          errorBody({
          error: "not_found",
          message: `vet402 has published no receipt for this purchase. ${PURCHASE_ID_MESSAGE}`,
          receipts_enabled: out.receiptsEnabled,
          documentation: PURCHASE_RECEIPT_DOCS,
        }),
          { status: 404, headers },
        );
      case "not_covered":
        return NextResponse.json(
          errorBody({
            error: "not_covered",
            day: out.day,
            message: "The day payload sealed for this receipt carries no merkle-root line. Check the purchase-receipt line in the day payload instead.",
            merkle_root_from_day: merkleRootLineFromDay(),
            documentation: PURCHASE_RECEIPT_DOCS,
          }),
          { status: 404, headers },
        );
      case "not_sealed_yet":
        return NextResponse.json(
          errorBody({ error: "not_sealed_yet", day: out.day, message: "Day D is sealed at 10:30 UTC on day D+1.", documentation: PURCHASE_RECEIPT_DOCS }),
          { status: 404, headers: { ...headers, "Cache-Control": "no-store" } },
        );
      case "inconsistent":
        logServerErrorSafe("purchase_receipts.proof.inconsistent", new Error(`${out.day} ${out.reason}`));
        return NextResponse.json(errorBody({
            error: "proof_unavailable",
            day: out.day,
            reason: out.reason,
            message: "The stored day payload and this receipt do not agree, so vet402 gives no proof for it.",
            documentation: PURCHASE_RECEIPT_DOCS,
          }), { status: 409, headers });
      case "ok": {
        const b = out.bundle;
        const body = {
          ...b,
          rule: INCLUSION_PROOF_RULE,
          day_payload_url: `${SITE}/api/v1/observatory/anchors/day?day=${b.day}`,
          anchors_url: `${SITE}/api/v1/observatory/anchors`,
          jwks_url: PURCHASE_RECEIPT_JWKS_URL,
          verify: `npx tsx cli/verify-proof.ts ${b.purchase_id}${b.merkle_root_in_payload ? "" : " --daily-key-file <saved /.well-known/vet402-daily-record-keys.json>"}`,
          retrieved_at: new Date().toISOString(),
          license: PURCHASE_RECEIPT_LICENSE,
          documentation: PURCHASE_RECEIPT_DOCS,
        };
        return signedJson(request, body, { status: 200, headers: withNoindex({ ...gate.cacheHeaders }) });
      }
    }
  } catch (error) {
    logServerErrorSafe("purchase_receipts.proof", error);
    return NextResponse.json(errorBody({ error: "observatory_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), { status: 503, headers });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
