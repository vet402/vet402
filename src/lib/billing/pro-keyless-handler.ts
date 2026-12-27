// ============================================================
// resetProKeylessSchemaReadyForTest、handleProKeylessHttp、handleProKeylessRecoveryHttp を export する。
// 入口: resetProKeylessSchemaReadyForTest、handleProKeylessHttp、handleProKeylessRecoveryHttp。
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { createPgPaymentStore, proUsdcSchemaReady } from "@/lib/payments/core/store-pg";
import { rowsOf } from "@/lib/settlements/upsert";
import { sql } from "drizzle-orm";
import { createProUsdcChainResolver } from "./pro-usdc-chain-resolver";
import { SAME_PRO_SIGNATURE_DETAIL } from "./pro-usdc-core";
import { createPgKeylessDirectory } from "./pro-keyless-directory";
import { getAccountById } from "@/lib/db/accounts";
import { buildProStripeGuardDeps } from "./pro-usdc-handler";
import { closingCheckoutsAfterGrant } from "./pro-grant-store";
import { handleProKeyless, handleProKeylessRecovery, type ProKeylessDeps } from "./pro-keyless-core";

const noStore = { "Cache-Control": "no-store" } as const;

let keylessReadyAt: number | null = null;
let keylessNotReadyUntil = 0;

export function resetProKeylessSchemaReadyForTest(): void {
  keylessReadyAt = null;
  keylessNotReadyUntil = 0;
}

async function proKeylessSchemaReady(nowMs: number): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  if (!(await proUsdcSchemaReady(db, nowMs))) return false;
  if (keylessReadyAt !== null) return true;
  if (nowMs < keylessNotReadyUntil) return false;
  try {
    const row = rowsOf<{ ready: boolean }>(
      await db.execute(sql`
        SELECT to_regclass('public.pro_keyless_wallets') IS NOT NULL
           AND to_regclass('public.pro_keyless_recovery_uses') IS NOT NULL AS ready
      `),
    )[0];
    if (row?.ready === true) {
      keylessReadyAt = nowMs;
      return true;
    }
  } catch {
    /* 表が無い */
  }
  keylessNotReadyUntil = nowMs + 60_000;
  return false;
}

async function defaultDeps(nowMs: number): Promise<ProKeylessDeps | null> {
  const db = getDb();
  if (!db || !(await proKeylessSchemaReady(nowMs))) return null;
  const stripeGuard = buildProStripeGuardDeps();
  return {
    store: closingCheckoutsAfterGrant(createPgPaymentStore(db)),
    directory: createPgKeylessDirectory(db),
    resolver: createProUsdcChainResolver(),
    loadAccount: async (accountId) => {
      const account = await getAccountById(accountId);
      if (!account) return null;
      return {
        id: account.id,
        plan: account.plan,
        stripeSubscriptionId: account.stripeSubscriptionId,
        stripeCustomerId: account.stripeCustomerId,
        proUntil: account.proUntil ?? null,
      };
    },
    ...stripeGuard,
  };
}

function unavailable(error: unknown, signed: boolean): NextResponse {
  if (isMissingSchemaError(error)) {
    return NextResponse.json({ error: "pro_keyless_not_ready" }, { status: 503, headers: noStore });
  }
  // 署名つきの要求では、settle の後に DB が落ちたのかもしれない。払っていないとは言わない。
  return NextResponse.json(
    { error: "temporarily_unavailable", ...(signed ? { charged: "unknown", detail: SAME_PRO_SIGNATURE_DETAIL } : {}) },
    { status: 503, headers: { ...noStore, "Retry-After": "2" } },
  );
}

export async function handleProKeylessHttp(request: NextRequest, override?: ProKeylessDeps): Promise<NextResponse> {
  try {
    const deps = override ?? (await defaultDeps(Date.now()));
    if (!deps) return NextResponse.json({ error: "pro_keyless_not_ready" }, { status: 503, headers: noStore });
    return await handleProKeyless(request, deps);
  } catch (error) {
    return unavailable(error, request.headers.has("PAYMENT-SIGNATURE"));
  }
}

export async function handleProKeylessRecoveryHttp(request: NextRequest, override?: ProKeylessDeps): Promise<NextResponse> {
  try {
    const deps = override ?? (await defaultDeps(Date.now()));
    if (!deps) return NextResponse.json({ error: "pro_keyless_not_ready" }, { status: 503, headers: noStore });
    return await handleProKeylessRecovery(request, deps);
  } catch (error) {
    return unavailable(error, request.headers.has("PAYMENT-SIGNATURE"));
  }
}
