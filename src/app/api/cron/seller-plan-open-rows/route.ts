import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { acquireLeaseFailClosed, type FailClosedLease } from "@/lib/cron/lease-fail-closed";
import { getDb } from "@/lib/db/client";
import type { ChainResolver } from "@/lib/payments/core/resolve";
import { createProUsdcChainResolver } from "@/lib/billing/pro-usdc-chain-resolver";
import { createPgSellerPlanStore } from "@/lib/billing/seller-plan-pg";
import type { SellerPlanStore } from "@/lib/billing/seller-plan-store";
import { SELLER_PLAN_NETWORK } from "@/lib/billing/seller-plan-terms";
import { SELLER_PLAN_SWEEP_BUDGET_MS, sellerPlanSweepStatus, sweepSellerPlanOpenRows } from "@/lib/billing/seller-plan-sweep";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { isOwnOveragePayer } from "@/lib/paid-check/ledger";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

// 売り手枠の終わっていない行（pending・released・古い received/settling）をチェーンで読み直し、着金なら枠を付ける。
// settle の結果が失われたまま払った人が同じ署名を送り直さなくても、枠と台帳が付く（2026-12-14 監査 高1・高2）。
// 秘密は既存の CRON_SECRET だけ。maxDuration 60 秒・予算 40 秒・リース 90 秒（pro-open-rows と同じ）。
export const maxDuration = 60;
const LEASE_TTL_SECONDS = 90;

export type SellerPlanOpenCronDeps = {
  store?: SellerPlanStore | null;
  resolver?: ChainResolver;
  isOwnWallet?: (payer: string) => Promise<boolean>;
  acquireLease?: (name: string, ttlSeconds: number) => Promise<FailClosedLease>;
  now?: () => number;
};

export async function handleSellerPlanOpenCron(request: NextRequest, deps: SellerPlanOpenCronDeps = {}): Promise<NextResponse> {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const acquire = deps.acquireLease ?? acquireLeaseFailClosed;
  const lease = await acquire("seller-plan-open-rows", LEASE_TTL_SECONDS);
  if (!lease.acquired && lease.reason === "unverified") {
    return NextResponse.json({ ok: false, error: "lease_unverified" }, { status: 503 });
  }
  if (!lease.acquired) {
    return NextResponse.json({ ok: true, skipped: "already_running" }, { status: 409 });
  }
  try {
    let store = deps.store;
    if (store === undefined) {
      const db = getDb();
      store = db ? createPgSellerPlanStore(db) : null;
    }
    if (!store) return NextResponse.json({ ok: false, error: "seller_plan_not_ready" }, { status: 503 });
    const summary = await sweepSellerPlanOpenRows({
      store,
      resolver: deps.resolver ?? createProUsdcChainResolver(),
      isOwnWallet: deps.isOwnWallet ?? ((payer) => isOwnOveragePayer({ network: SELLER_PLAN_NETWORK, payer }, null)),
      now: deps.now,
      budgetMs: SELLER_PLAN_SWEEP_BUDGET_MS,
    });
    const status = sellerPlanSweepStatus(summary);
    if (status !== 200) logServerErrorSafe("cron.seller_plan_open_rows", `${summary.rowErrors} row error(s)`);
    return NextResponse.json({ ok: status === 200, ...summary }, { status });
  } catch (error) {
    // 表がまだ無い（本番に SQL を流す前）は 503 で知らせる。500 にしない。
    if (isMissingSchemaError(error)) return NextResponse.json({ ok: false, error: "seller_plan_not_ready" }, { status: 503 });
    logServerErrorSafe("cron.seller_plan_open_rows", error);
    return NextResponse.json({ ok: false, error: "seller_plan_open_rows_failed" }, { status: 500 });
  } finally {
    await lease.release();
  }
}

export async function GET(request: NextRequest) {
  return handleSellerPlanOpenCron(request);
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
