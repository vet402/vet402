import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { acquireLeaseFailClosed } from "@/lib/cron/lease-fail-closed";
import { getDb } from "@/lib/db/client";
import { createPgPaymentStore, paymentCoreSchemaReady } from "@/lib/payments/core/store-pg";
import { ledgerForOpenRow, resolverByNetwork, sweepPaidCheckOpenRows } from "@/lib/paid-check/open-sweep";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

// paid_check と paid_find の開いた行（有料チェック・有料の検索・鍵なしの超過分・有料の RWA の 2 本）をチェーンで読み直す。Pro の sweep には混ぜない（付与しない）。
// 再送が来なくても pending と released が settled か failed まで進む。
export const maxDuration = 60;
const LEASE_TTL_SECONDS = 90;

export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const lease = await acquireLeaseFailClosed("paid-check-open-rows", LEASE_TTL_SECONDS);
  if (!lease.acquired && lease.reason === "unverified") {
    return NextResponse.json({ ok: false, error: "lease_unverified" }, { status: 503 });
  }
  if (!lease.acquired) {
    return NextResponse.json({ ok: true, skipped: "already_running" }, { status: 409 });
  }
  try {
    const db = getDb();
    if (!db || !(await paymentCoreSchemaReady(db))) {
      return NextResponse.json({ ok: false, error: "paid_check_not_ready" }, { status: 503 });
    }
    const summary = await sweepPaidCheckOpenRows({
      store: createPgPaymentStore(db),
      resolver: resolverByNetwork(),
      ledgerFor: ledgerForOpenRow,
    });
    if (summary.rowErrors > 0) {
      logServerErrorSafe("cron.paid_check_open_rows", `${summary.rowErrors} row error(s)`);
      return NextResponse.json({ ok: false, error: "row_errors", ...summary }, { status: 500 });
    }
    return NextResponse.json({ ok: true, ...summary });
  } catch (error) {
    logServerErrorSafe("cron.paid_check_open_rows", error);
    return NextResponse.json({ ok: false, error: "paid_check_open_rows_failed" }, { status: 500 });
  } finally {
    await lease.release();
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
