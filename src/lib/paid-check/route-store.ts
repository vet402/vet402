// ============================================================
// 支払いを受ける route が使う、支払いの行の置き場（2026-12-23・監査 高2）。
// 入口: routePaymentStore、routeChainResolver、ledgerRouteOf。
// 呼び手: 鍵なしの超過分（keyless-daily/overage-payment.ts）・有料の RWA の 2 本・cron paid-check-open-rows。
// ============================================================
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { createMemoryPaymentStore } from "@/lib/payments/core/store-memory";
import { createPgPaymentStore, paymentCoreSchemaReady } from "@/lib/payments/core/store-pg";
import type { ChainResolver } from "@/lib/payments/core/resolve";
import type { PaymentStore } from "@/lib/payments/core/store";
import { PAID_CHECK_ROUTE } from "./config";

/** 芯の表: 無い DB / 使える / 本番 DB だが表が無い・未読み込み。 */
export type PaymentCoreStoreMode = "memory" | "postgres" | "unavailable";

let modeForTest: PaymentCoreStoreMode | null = null;
export function setPaymentCoreStoreModeForTest(mode: PaymentCoreStoreMode | null): void {
  modeForTest = mode;
}

export async function paymentCoreStoreMode(nowMs: number = Date.now()): Promise<PaymentCoreStoreMode> {
  if (modeForTest) return modeForTest;
  const db = getDb();
  if (!db) return "memory";
  return (await paymentCoreSchemaReady(db, nowMs)) ? "postgres" : "unavailable";
}

/** 本番 DB があるのに芯の表を使えない時。確認も決済もしない。 */
export function storeUnavailableResponse(headers: Record<string, string>): NextResponse {
  return NextResponse.json(
    { error: "temporarily_unavailable", charged: false },
    { status: 503, headers: { ...headers, "Cache-Control": "no-store", "Retry-After": "5" } },
  );
}

let forTest: { store: PaymentStore; resolver: ChainResolver | null } | null = null;
export function setRoutePaymentForTest(deps: { store: PaymentStore; resolver: ChainResolver | null } | null): void {
  forTest = deps;
}

/** 行を読めない置き場。芯は、形と署名の検査の後の最初の読みで止まり、何も送らずに 503 を返す。 */
const UNREADABLE_STORE = {
  get: async () => {
    throw new Error("payment_authorizations_not_ready");
  },
} as unknown as PaymentStore;

/**
 * DB に芯の表があれば Postgres。DB はあるのに表が無い・読めない時は、支払いを受けない置き場（503）。
 * DB そのものが無い環境（手元・単体の試験）では、その要求だけのメモリの置き場。
 */
export async function routePaymentStore(nowMs: number = Date.now()): Promise<PaymentStore> {
  if (forTest) return forTest.store;
  const db = getDb();
  if (!db) return createMemoryPaymentStore();
  return (await paymentCoreSchemaReady(db, nowMs)) ? createPgPaymentStore(db) : UNREADABLE_STORE;
}

export function routeChainResolver(create: () => ChainResolver): ChainResolver | null {
  return forTest ? forTest.resolver : create();
}

/** 台帳の route。cron は行しか持たないので、結び付いた URL の path から決める。知らない path は今までどおり paid:check。 */
export const RWA_PAID_BASE_ROUTE = "rwa:paid:base";
export const RWA_PAID_USDG_ROUTE = "rwa:paid:usdg";

export function ledgerRouteOf(bindingValue: string): string {
  let path: string;
  try {
    path = new URL(bindingValue.slice(bindingValue.indexOf(" ") + 1)).pathname;
  } catch {
    return PAID_CHECK_ROUTE;
  }
  if (path.startsWith("/api/v1/rwa/paid/base/facts/")) return RWA_PAID_BASE_ROUTE;
  if (path.startsWith("/api/v1/rwa/paid/facts/")) return RWA_PAID_USDG_ROUTE;
  if (path === "/api/v1/check") return "overage:check";
  if (path === "/api/v1/decision") return "overage:decision";
  if (/^\/api\/v1\/resources\/[^/]+\/decision$/.test(path)) return "overage:resource-decision";
  return PAID_CHECK_ROUTE;
}
