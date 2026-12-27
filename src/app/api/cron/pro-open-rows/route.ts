import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { acquireLeaseFailClosed, type FailClosedLease } from "@/lib/cron/lease-fail-closed";
import { getDb } from "@/lib/db/client";
import { createPgPaymentStore, proUsdcSchemaReady } from "@/lib/payments/core/store-pg";
import type { LedgerEntry, PaymentRow, PaymentStore } from "@/lib/payments/core/store";
import type { ChainResolver } from "@/lib/payments/core/resolve";
import { closingCheckoutsAfterGrant } from "@/lib/billing/pro-grant-store";
import { createProUsdcChainResolver } from "@/lib/billing/pro-usdc-chain-resolver";
import { PRO_OPEN_SWEEP_BUDGET_MS, proOpenCronResponse, sweepProOpenRows } from "@/lib/billing/pro-open-sweep";
import { PRO_KEYLESS_ROUTE } from "@/lib/billing/pro-keyless-plan";
import { PRO_USDC_NETWORK, PRO_USDC_ROUTE } from "@/lib/billing/pro-usdc-plan";
import { isOwnOveragePayer } from "@/lib/paid-check/ledger";
import type { OwnWalletContext } from "@/lib/settlements/own-wallets";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

// Pro の開いた行（と released）をチェーンで読み直し、settled なら付与する。
// 払った人が再 POST しなくても pending が付与まで進む。二重付与は fulfillProGrant の
// fulfilled_at が防ぎ、同時起動はリースが 1 本に絞る。失敗した行は状態を変えず次回へ回す。
// 過去ブロックの状態が履歴でないまま残る行は 500（監視が ALERTS に書く）。
//
// maxDuration 60 秒。予算 40 秒 + 進行中の 1 読み 15 秒 < 60 秒。リースは 90 秒。
export const maxDuration = 60;
const LEASE_TTL_SECONDS = 90;

export type ProOpenCronDeps = {
  store?: PaymentStore | null;
  resolver?: ChainResolver;
  ledgerFor?: (row: PaymentRow) => Promise<LedgerEntry>;
  /** 既定の ledgerFor が使う自社の財布の一覧。省くと loadOwnWalletContext で読む。 */
  ownWalletContext?: OwnWalletContext | null;
  acquireLease?: (name: string, ttlSeconds: number) => Promise<FailClosedLease>;
  now?: () => number;
};

async function defaultStore(): Promise<PaymentStore | null> {
  const db = getDb();
  if (!db) return null;
  if (!(await proUsdcSchemaReady(db))) return null;
  return closingCheckoutsAfterGrant(createPgPaymentStore(db));
}

/**
 * 台帳の route だけを選ぶ。settle の判定は変えない。
 * 鍵なしの入金は api_key_id を空で残す。鍵つきの入金は鍵 id を書く。
 * 口座が pro_keyless_wallets にあるかは見ない。その口座の鍵で鍵つきの口を払うと、入金口は pro:usdc-30d を書く。
 */
export function proOpenLedgerRoute(row: Pick<PaymentRow, "apiKeyId">): string {
  return row.apiKeyId === null ? PRO_KEYLESS_ROUTE : PRO_USDC_ROUTE;
}

function defaultLedger(ownCtx: OwnWalletContext | null | undefined) {
  return async (row: PaymentRow): Promise<LedgerEntry> => {
    const isOwn = await isOwnOveragePayer({ network: PRO_USDC_NETWORK, payer: row.payer }, ownCtx);
    return { rail: "x402", payer: row.payer, route: proOpenLedgerRoute(row), isOwnWallet: isOwn };
  };
}

export async function handleProOpenCron(request: NextRequest, deps: ProOpenCronDeps = {}): Promise<NextResponse> {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const acquire = deps.acquireLease ?? acquireLeaseFailClosed;
  const lease = await acquire("pro-open-rows", LEASE_TTL_SECONDS);
  if (!lease.acquired && lease.reason === "unverified") {
    return NextResponse.json({ ok: false, error: "lease_unverified" }, { status: 503 });
  }
  if (!lease.acquired) {
    return NextResponse.json({ ok: true, skipped: "already_running" }, { status: 409 });
  }
  try {
    const store = deps.store !== undefined ? deps.store : await defaultStore();
    if (!store) {
      return NextResponse.json({ ok: false, error: "pro_usdc_not_ready" }, { status: 503 });
    }
    const summary = await sweepProOpenRows({
      store,
      resolver: deps.resolver ?? createProUsdcChainResolver(),
      ledgerFor: deps.ledgerFor ?? defaultLedger(deps.ownWalletContext),
      now: deps.now,
      budgetMs: PRO_OPEN_SWEEP_BUDGET_MS,
    });
    const answered = proOpenCronResponse(summary);
    if (answered.status !== 200) {
      logServerErrorSafe(
        "cron.pro_open_rows",
        `${summary.historicalUnresolved} historical unresolved, ${summary.rowErrors} row error(s)`,
      );
    }
    return NextResponse.json(answered.body, { status: answered.status });
  } catch (error) {
    logServerErrorSafe("cron.pro_open_rows", error);
    return NextResponse.json({ ok: false, error: "pro_open_rows_failed" }, { status: 500 });
  } finally {
    await lease.release();
  }
}

export async function GET(request: NextRequest) {
  return handleProOpenCron(request);
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
