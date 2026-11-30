import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { getDb } from "@/lib/db/client";
import { issuePurchaseReceipts } from "@/lib/receipts/purchase-receipt-store";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

/**
 * 購入受領証 purchase_receipt.v1 を発行する（2026-11-30 A-L4）。3 時間ごと。
 * 表（scripts/sql/2026-12-01-purchase-receipts.sql）が無い DB、署名鍵が無い環境では何もせず status で返す。
 * 同時に 2 本走っても、同じ前の受領証を継げるのは 1 本だけ（purchase_receipts_chain_uq）。
 */
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const db = getDb();
  if (!db) return NextResponse.json({ ok: false, error: "DATABASE_URL is not configured" }, { status: 500 });
  try {
    const result = await issuePurchaseReceipts(db);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    logServerErrorSafe("cron.purchase-receipts", error);
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
