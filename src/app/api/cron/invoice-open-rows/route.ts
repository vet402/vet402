import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { acquireLeaseFailClosed, type FailClosedLease } from "@/lib/cron/lease-fail-closed";
import { getDb } from "@/lib/db/client";
import { createInvoiceChainReader } from "@/lib/invoices/chain-reader";
import { invoicePagesEnabled } from "@/lib/invoices/config";
import { invoicesSchemaReady } from "@/lib/invoices/store";
import { sweepInvoices } from "@/lib/invoices/sweep";
import { payToFlagsOf } from "@/lib/payto-flags/ofac-sdn";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

// invoice の開いた行をチェーンで読み直す。INVOICE_PAGES_ENABLED が入の時だけ動く（既定は切）。
export const maxDuration = 60;
const LEASE_TTL_SECONDS = 90;
/** 最後の行の読み取り（INVOICE_CHAIN_BUDGET_MS）と書き込みが maxDuration に収まる所まで。 */
const START_WITHIN_MS = 40_000;

/** check と同じ OFAC SDN の pay_to_flags 一覧で店の財布（pay_to）を見る。 */
async function isSellerBlockedOnCheckList(_network: string, payTo: string): Promise<boolean> {
  return payToFlagsOf([payTo]).length > 0;
}

export type InvoiceOpenRowsCronDeps = {
  db?: ReturnType<typeof getDb>;
  readChain?: ReturnType<typeof createInvoiceChainReader>;
  isSellerBlocked?: (network: string, payTo: string) => Promise<boolean>;
  acquireLease?: (name: string, ttlSeconds: number) => Promise<FailClosedLease>;
};

export async function handleInvoiceOpenRowsCron(
  request: NextRequest,
  deps: InvoiceOpenRowsCronDeps = {},
): Promise<NextResponse> {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  if (!invoicePagesEnabled()) {
    return NextResponse.json({ ok: true, skipped: "disabled" });
  }
  const acquire = deps.acquireLease ?? acquireLeaseFailClosed;
  const lease = await acquire("invoice-open-rows", LEASE_TTL_SECONDS);
  if (!lease.acquired && lease.reason === "unverified") {
    return NextResponse.json({ ok: false, error: "lease_unverified" }, { status: 503 });
  }
  if (!lease.acquired) {
    return NextResponse.json({ ok: true, skipped: "already_running" }, { status: 409 });
  }
  try {
    const db = deps.db ?? getDb();
    if (!db || !(await invoicesSchemaReady(db))) {
      return NextResponse.json({ ok: false, error: "invoice_not_ready" }, { status: 503 });
    }
    const summary = await sweepInvoices({
      db,
      startWithinMs: START_WITHIN_MS,
      readChain: deps.readChain ?? createInvoiceChainReader(),
      isSellerBlocked: deps.isSellerBlocked ?? isSellerBlockedOnCheckList,
    });
    if (summary.errors > 0) {
      logServerErrorSafe("cron.invoice_open_rows", `${summary.errors} row error(s)`);
      const errorRows = summary.errorRows.map((row) => ({ invoiceId: row.invoiceId, message: row.message }));
      return NextResponse.json({ ok: false, error: "row_errors", ...summary, errorRows }, { status: 500 });
    }
    return NextResponse.json({ ok: true, ...summary });
  } catch (error) {
    logServerErrorSafe("cron.invoice_open_rows", error);
    return NextResponse.json({ ok: false, error: "invoice_open_rows_failed" }, { status: 500 });
  } finally {
    await lease.release();
  }
}

export async function GET(request: NextRequest) {
  return handleInvoiceOpenRowsCron(request);
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);