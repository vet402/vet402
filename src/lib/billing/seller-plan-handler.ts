// ============================================================
// 売り手枠の HTTP。署名も host も無いときは DB を見ずに 402 を返す。
// 入口: handleSellerPlanHttp。呼び手: src/app/api/v1/billing/seller-plan。
// 注意: 表が無いときは 503。settle しない。
// ============================================================
import { errorBody } from "@/lib/api/error-body";
import { NextRequest, NextResponse } from "next/server";
import { sql } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";
import { logServerWarnSafe } from "@/lib/util/log-safe";

import { createProUsdcChainResolver } from "./pro-usdc-chain-resolver";
import {
  handleSellerPlan,
  handleSellerPlanGrantStatus,
  handleSellerPlanProof,
  handleSellerPlanProofConfirm,
  SAME_SIGNATURE_DETAIL,
  SELLER_PLAN_BROWSER_PAY_HEADER,
  sellerPlanPaymentRequired,
  type SellerPlanDeps,
} from "./seller-plan-core";
import { createPgSellerPlanStore } from "./seller-plan-pg";
import {
  markSellerPlanBrowserRefusedReady,
  resetSellerPlanBrowserRefusedReady,
  sellerPlanBrowserRefusedReadyAt,
} from "./seller-plan-refused-ready";

const noStore = { "Cache-Control": "no-store" } as const;

let readyAt: number | null = null;
let notReadyUntil = 0;
let tokenHashReadyAt: number | null = null;
let tokenHashNotReadyUntil = 0;
let browserRefusedNotReadyUntil = 0;

export function resetSellerPlanSchemaReadyForTest(): void {
  readyAt = null;
  notReadyUntil = 0;
  tokenHashReadyAt = null;
  tokenHashNotReadyUntil = 0;
  browserRefusedNotReadyUntil = 0;
  resetSellerPlanBrowserRefusedReady();
}

export function markSellerPlanBrowserRefusedReadyForTest(): void {
  markSellerPlanBrowserRefusedReady(Date.now());
}

export { sellerPlanBrowserRefusedLedgerHasBeenReady } from "./seller-plan-refused-ready";

export const SELLER_PLAN_PROOF_TOKEN_HASH_NOT_READY = "seller_plan_proof_token_hash_not_ready";
const SELLER_PLAN_PROOF_TOKEN_HASH_SQL = "scripts/sql/2026-12-20-seller-plan-proof-token-hash.sql";

type ReadyExec = { execute(q: ReturnType<typeof sql>): Promise<unknown> };

/** 既存の seller-plan POST に要る表・列・関所の索引・トークンの主キーがそろっているか（そろっていなければ 503 seller_plan_not_ready）。proofs.token_hash は見ない。 */
export async function sellerPlanSchemaReadyOn(db: ReadyExec): Promise<boolean> {
  const row = rowsOf<{ ready: boolean }>(
    await db.execute(sql`
      SELECT to_regclass('public.seller_plan_challenges') IS NOT NULL
         AND to_regclass('public.seller_plan_proofs') IS NOT NULL
         AND to_regclass('public.seller_plan_grants') IS NOT NULL
         AND to_regclass('public.seller_plan_authorizations') IS NOT NULL
         AND to_regclass('public.x402_overage_payments') IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'seller_plan_authorizations' AND column_name = 'tier'
         )
         AND EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'seller_plan_grants' AND column_name = 'amount_atomic'
         )
         -- 2026-12-14 再監査 新5: 同時の 2 本目を止める関所（部分一意索引）と、トークンを上書きしない主キーが無い表では払わせない。
         AND to_regclass('public.seller_plan_authorizations_one_open_per_host') IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM information_schema.key_column_usage k
           JOIN information_schema.table_constraints t
             ON t.constraint_name = k.constraint_name AND t.table_schema = k.table_schema
           WHERE t.table_schema = 'public' AND t.table_name = 'seller_plan_challenges'
             AND t.constraint_type = 'PRIMARY KEY' AND k.column_name = 'token_hash'
         ) AS ready
    `),
  )[0];
  return row?.ready === true;
}

/** ブラウザ払いの拒否台帳を使う経路だけが見る。表が無ければその経路だけ 503。 */
export async function sellerPlanBrowserRefusedNoncesReadyOn(db: ReadyExec): Promise<boolean> {
  const row = rowsOf<{ ready: boolean }>(
    await db.execute(sql`
      SELECT to_regclass('public.seller_plan_browser_refused_nonces') IS NOT NULL AS ready
    `),
  )[0];
  return row?.ready === true;
}

/** 証明トークンを照合・保存する経路だけが見る。列が無ければその経路だけ 503。 */
export async function sellerPlanProofTokenHashReadyOn(db: ReadyExec): Promise<boolean> {
  const row = rowsOf<{ ready: boolean }>(
    await db.execute(sql`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'seller_plan_proofs' AND column_name = 'token_hash'
      ) AS ready
    `),
  )[0];
  return row?.ready === true;
}

async function schemaReady(nowMs: number): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  if (readyAt !== null) return true;
  if (nowMs < notReadyUntil) return false;
  try {
    if (await sellerPlanSchemaReadyOn(db)) {
      readyAt = nowMs;
      return true;
    }
  } catch {
    /* 表が無い */
  }
  notReadyUntil = nowMs + 60_000;
  return false;
}

async function proofTokenHashReady(nowMs: number): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  if (tokenHashReadyAt !== null) return true;
  if (nowMs < tokenHashNotReadyUntil) return false;
  try {
    if (await sellerPlanProofTokenHashReadyOn(db)) {
      tokenHashReadyAt = nowMs;
      return true;
    }
  } catch {
    /* 列が無い */
  }
  tokenHashNotReadyUntil = nowMs + 60_000;
  return false;
}

async function browserRefusedNoncesReady(nowMs: number): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  if (sellerPlanBrowserRefusedReadyAt() !== null) return true;
  if (nowMs < browserRefusedNotReadyUntil) return false;
  try {
    if (await sellerPlanBrowserRefusedNoncesReadyOn(db)) {
      markSellerPlanBrowserRefusedReady(nowMs);
      return true;
    }
  } catch {
    /* 表が無い */
  }
  browserRefusedNotReadyUntil = nowMs + 60_000;
  return false;
}

function browserPaySignedRequest(request: NextRequest): boolean {
  if (request.headers.get(SELLER_PLAN_BROWSER_PAY_HEADER) !== "1") return false;
  const sig = request.headers.get("PAYMENT-SIGNATURE");
  return typeof sig === "string" && sig.trim() !== "";
}

function requestUsesProofTokenHash(request: NextRequest): boolean {
  const raw = request.headers.get("x-vet402-seller-plan-proof");
  return typeof raw === "string" && /^[0-9a-f]{64}$/.test(raw);
}

async function defaultDeps(nowMs: number): Promise<SellerPlanDeps | null> {
  const db = getDb();
  if (!db || !(await schemaReady(nowMs))) return null;
  return {
    store: createPgSellerPlanStore(db),
    resolver: createProUsdcChainResolver(),
    nowMs: () => nowMs,
  };
}

const grantStatusHeaders = { ...noStore, Vary: "x-vet402-seller-plan-proof" } as const;

function notReady(): NextResponse {
  return NextResponse.json({ error: "seller_plan_not_ready" }, { status: 503, headers: noStore });
}

function grantStatusNotReady(): NextResponse {
  return NextResponse.json({ error: "seller_plan_not_ready" }, { status: 503, headers: grantStatusHeaders });
}

function proofTokenHashNotReady(headers: Record<string, string> = noStore): NextResponse {
  logServerWarnSafe(
    "seller_plan_proof_token_hash_not_ready",
    `seller_plan_proofs.token_hash is missing. Apply ${SELLER_PLAN_PROOF_TOKEN_HASH_SQL} before deploy.`,
  );
  return NextResponse.json(
    { error: "seller_plan_not_ready", reason: SELLER_PLAN_PROOF_TOKEN_HASH_NOT_READY },
    { status: 503, headers },
  );
}

/** 払いの口の charged。署名つきなら、settle の後に落ちたのかもしれないので "unknown"。署名が無ければ false。 */
function chargedOf(request: NextRequest): false | "unknown" {
  return request.headers.get("PAYMENT-SIGNATURE") ? "unknown" : false;
}

function payUnavailable(request: NextRequest, error: "seller_plan_not_ready" | "temporarily_unavailable"): NextResponse {
  const charged = chargedOf(request);
  return NextResponse.json(
    errorBody({
      error,
      message: "vet402 could not finish this request just now. Send the same request again in a few seconds.",
      charged,
      ...(charged === "unknown" ? { detail: SAME_SIGNATURE_DETAIL } : {}),
    }),
    { status: 503, headers: { ...noStore, "Retry-After": "2" } },
  );
}

function unavailable(error: unknown): NextResponse {
  if (isMissingSchemaError(error)) return notReady();
  return NextResponse.json({ error: "temporarily_unavailable" }, { status: 503, headers: { ...noStore, "Retry-After": "2" } });
}

function unsignedWithoutHost(request: NextRequest): boolean {
  if (request.headers.get("PAYMENT-SIGNATURE")) return false;
  const raw = request.nextUrl.searchParams.get("host");
  return raw === null || raw.trim() === "";
}

export async function handleSellerPlanHttp(request: NextRequest, override?: SellerPlanDeps): Promise<NextResponse> {
  if (!override && unsignedWithoutHost(request)) return sellerPlanPaymentRequired(null);
  try {
    if (!override && browserPaySignedRequest(request)) {
      const nowMs = Date.now();
      if (!(await schemaReady(nowMs))) return payUnavailable(request, "seller_plan_not_ready");
      if (!(await browserRefusedNoncesReady(nowMs))) return payUnavailable(request, "seller_plan_not_ready");
    }
    const deps = override ?? (await defaultDeps(Date.now()));
    if (!deps) return payUnavailable(request, "seller_plan_not_ready");
    return await handleSellerPlan(request, deps);
  } catch (error) {
    return payUnavailable(request, isMissingSchemaError(error) ? "seller_plan_not_ready" : "temporarily_unavailable");
  }
}

export async function handleSellerPlanGrantStatusHttp(request: NextRequest, override?: SellerPlanDeps): Promise<NextResponse> {
  try {
    if (!override && requestUsesProofTokenHash(request)) {
      if (!(await schemaReady(Date.now()))) return grantStatusNotReady();
      if (!(await proofTokenHashReady(Date.now()))) return proofTokenHashNotReady(grantStatusHeaders);
    }
    const deps = override ?? (await defaultDeps(Date.now()));
    if (!deps) return grantStatusNotReady();
    const response = await handleSellerPlanGrantStatus(request, deps);
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Vary", "x-vet402-seller-plan-proof");
    return response;
  } catch (error) {
    const response = unavailable(error);
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Vary", "x-vet402-seller-plan-proof");
    return response;
  }
}

async function hostFromBody(request: NextRequest): Promise<string> {
  const body = (await request.json().catch(() => null)) as { host?: unknown } | null;
  return body && typeof body.host === "string" ? body.host : "";
}

export async function handleSellerPlanProofHttp(request: NextRequest, override?: SellerPlanDeps): Promise<NextResponse> {
  try {
    const deps = override ?? (await defaultDeps(Date.now()));
    if (!deps) return notReady();
    return await handleSellerPlanProof(request, deps, { host: await hostFromBody(request) });
  } catch (error) {
    return unavailable(error);
  }
}

export async function handleSellerPlanProofConfirmHttp(request: NextRequest, override?: SellerPlanDeps): Promise<NextResponse> {
  try {
    if (!override && !(await proofTokenHashReady(Date.now()))) {
      if (!(await schemaReady(Date.now()))) return notReady();
      return proofTokenHashNotReady();
    }
    const deps = override ?? (await defaultDeps(Date.now()));
    if (!deps) return notReady();
    return await handleSellerPlanProofConfirm(request, deps, { host: await hostFromBody(request) });
  } catch (error) {
    return unavailable(error);
  }
}
