import { NextRequest, NextResponse } from "next/server";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { publicRateLimit } from "@/lib/api/public-route";
import { withNoindex } from "@/lib/api/public-read-robots";
import { getDb } from "@/lib/db/client";
import { listPurchaseReceiptsIssuedOnDay } from "@/lib/receipts/purchase-receipt-store";
import { PURCHASE_RECEIPT_LICENSE_URL, purchaseReceiptsJsonl } from "@/lib/receipts/purchase-receipt-public";
import { logServerErrorSafe } from "@/lib/util/log-safe";

/**
 * GET /data/receipts/YYYY-MM-DD.jsonl — その UTC 日に出した購入受領証を 1 行 1 件で（A-L4 R5・A-W3。CC BY 4.0）。
 * 行の集合は、その日の台帳 root に足した purchase-receipt:v1 の行と同じ（receipt_sha256 の昇順）。
 * 終わった日は変わらないので長く写しに置く。今日の分は増えるので短くする。
 */
const FILE_RE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const RL_LIMIT = 20;
const RL_WINDOW_MS = 60_000;

export const dynamic = "force-dynamic";

function isRealDay(day: string): boolean {
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === day;
}

export async function GET(request: NextRequest, context: { params: Promise<{ file: string }> }) {
  const gate = await publicRateLimit(request, "purchase-receipts-jsonl", RL_LIMIT, RL_WINDOW_MS);
  if (!gate.ok) return gate.response;
  const headers = withNoindex(gate.headers);
  if ([...request.nextUrl.searchParams.keys()].length > 0) {
    return NextResponse.json({ error: "invalid_query", allowed: [] }, { status: 400, headers });
  }
  const { file } = await context.params;
  const m = FILE_RE.exec(file);
  if (!m || !isRealDay(m[1])) return NextResponse.json({ error: "not_found" }, { status: 404, headers });
  const day = m[1];
  const today = new Date().toISOString().slice(0, 10);
  if (day > today) return NextResponse.json({ error: "not_found" }, { status: 404, headers });

  const db = getDb();
  if (!db) return NextResponse.json({ error: "observatory_unavailable" }, { status: 503, headers });
  try {
    const receipts = await listPurchaseReceiptsIssuedOnDay(db, day);
    const text = receipts === "missing_table" ? "" : purchaseReceiptsJsonl(receipts);
    const closed = day < today;
    return new NextResponse(text, {
      status: 200,
      headers: withNoindex({
        ...gate.cacheHeaders,
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": closed ? "public, s-maxage=86400, stale-while-revalidate=3600" : "public, s-maxage=300",
        "x-vet402-day-closed": closed ? "true" : "false",
        "x-vet402-license": "CC-BY-4.0",
        Link: `<${PURCHASE_RECEIPT_LICENSE_URL}>; rel="license", <https://vet402.com/docs/receipts>; rel="describedby"`,
      }),
    });
  } catch (error) {
    logServerErrorSafe("purchase_receipts.jsonl", error);
    return NextResponse.json({ error: "observatory_unavailable" }, { status: 503, headers });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
