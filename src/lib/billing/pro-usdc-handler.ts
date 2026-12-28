// ============================================================
// ProUsdcDeps、handleProUsdc を export する。
// 入口: ProUsdcDeps、handleProUsdc。
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import { authenticateApiRequest } from "@/lib/api/guard";
import { getDb } from "@/lib/db/client";
import { getAccountById } from "@/lib/db/accounts";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { createPgPaymentStore, proUsdcSchemaReady } from "@/lib/payments/core/store-pg";
import { createProUsdcChainResolver } from "./pro-usdc-chain-resolver";
import { isStripeConfigured } from "./plans";
import { usdcBlockedByStripePro } from "./pro-usdc-plan";
import {
  expireOpenSubscriptionCheckouts,
  stripeReaderFromClient,
  usdcBlockedByLivingStripeSubscription,
} from "./subscription-guard";
import { getStripe } from "./stripe";
import { closingCheckoutsAfterGrant } from "./pro-grant-store";
import { SAME_PRO_SIGNATURE_DETAIL, buildProCtx, handleProUsdcSigned, handleProUsdcUnsigned, type ProCoreDeps } from "./pro-usdc-core";
import type { PaymentStore } from "@/lib/payments/core/store";
import type { ChainResolver } from "@/lib/payments/core/resolve";

const noStore = { "Cache-Control": "no-store" } as const;

export function buildProStripeGuardDeps(): Pick<ProCoreDeps, "stripeLivingCheck" | "expireStripeCheckouts"> {
  return {
    stripeLivingCheck: async (acc) => {
      if (!isStripeConfigured()) {
        return usdcBlockedByStripePro(acc)
          ? ({ blocked: true as const, kind: "stripe_pro_active" as const })
          : ({ blocked: false as const });
      }
      if (!acc.stripeCustomerId) {
        return usdcBlockedByStripePro(acc)
          ? ({ blocked: true as const, kind: "stripe_pro_active" as const })
          : ({ blocked: false as const });
      }
      return usdcBlockedByLivingStripeSubscription({
        reader: stripeReaderFromClient(getStripe()),
        customerId: acc.stripeCustomerId,
      });
    },
    expireStripeCheckouts: async (customerId) => {
      if (!isStripeConfigured()) return;
      await expireOpenSubscriptionCheckouts({
        reader: stripeReaderFromClient(getStripe()),
        customerId,
      });
    },
  };
}

export type ProUsdcDeps = {
  authenticate?: typeof authenticateApiRequest;
  loadAccount?: typeof getAccountById;
  schemaReady?: (nowMs: number) => Promise<boolean>;
  paymentStore?: () => Promise<PaymentStore | null>;
  resolver?: ChainResolver | null;
  verifyPayment?: ProCoreDeps["verifyPayment"];
  settlePayment?: ProCoreDeps["settlePayment"];
  cdpConfigured?: ProCoreDeps["cdpConfigured"];
  /** 自社の財布の一覧。省くと台帳を書くときに loadOwnWalletContext で読む。 */
  ownWalletContext?: ProCoreDeps["ownWalletContext"];
  nowMs?: () => number;
};

async function defaultStore(nowMs: number): Promise<PaymentStore | null> {
  const db = getDb();
  if (!db) return null;
  if (!(await proUsdcSchemaReady(db, nowMs))) return null;
  return closingCheckoutsAfterGrant(createPgPaymentStore(db));
}

function unavailable(error: unknown, signed: boolean): NextResponse {
  if (isMissingSchemaError(error)) {
    return NextResponse.json(
      { error: "pro_usdc_not_ready", ...(signed ? { charged: "unknown", detail: SAME_PRO_SIGNATURE_DETAIL } : {}) },
      { status: 503, headers: noStore },
    );
  }
  // 署名つきの要求では、settle の後に DB が落ちたのかもしれない。払っていないとは言わない。
  return NextResponse.json(
    { error: "temporarily_unavailable", ...(signed ? { charged: "unknown", detail: SAME_PRO_SIGNATURE_DETAIL } : {}) },
    { status: 503, headers: { ...noStore, "Retry-After": "2" } },
  );
}

export async function handleProUsdc(request: NextRequest, deps: ProUsdcDeps = {}): Promise<NextResponse> {
  const nowMs = (deps.nowMs ?? Date.now)();
  const auth = await (deps.authenticate ?? authenticateApiRequest)(request);
  if (!auth.ok) return auth.error as NextResponse;

  const ownerId = auth.ctx.ownerId;
  if (!ownerId || auth.ctx.apiKeyId === "dev" || ownerId === "dev") {
    return NextResponse.json({ error: "invalid_api_key" }, { status: 401, headers: noStore });
  }

  try {
    const db = getDb();
    const ready = deps.schemaReady ?? ((t) => defaultStore(t).then((s) => s !== null));
    if (!(await ready(nowMs))) {
      if (db && request.headers.has("PAYMENT-SIGNATURE")) {
        return NextResponse.json(
          { error: "pro_usdc_not_ready", charged: "unknown", detail: SAME_PRO_SIGNATURE_DETAIL },
          { status: 503, headers: { ...noStore, "Retry-After": "5" } },
        );
      }
      return NextResponse.json({ error: "pro_usdc_not_ready" }, { status: 503, headers: noStore });
    }
    const store = deps.paymentStore ? await deps.paymentStore() : await defaultStore(nowMs);
    if (!store) return NextResponse.json({ error: "pro_usdc_not_ready" }, { status: 503, headers: noStore });

    const account = await (deps.loadAccount ?? getAccountById)(ownerId);
    if (!account) return NextResponse.json({ error: "invalid_api_key" }, { status: 401, headers: noStore });

    const loadAccount = deps.loadAccount ?? getAccountById;
    const coreDeps: ProCoreDeps = {
      store,
      account: {
        id: account.id,
        plan: account.plan,
        stripeSubscriptionId: account.stripeSubscriptionId,
        stripeCustomerId: account.stripeCustomerId,
        proUntil: account.proUntil ?? null,
      },
      loadAccount: async (accountId) => {
        const row = await loadAccount(accountId);
        if (!row) return null;
        return {
          id: row.id,
          plan: row.plan,
          stripeSubscriptionId: row.stripeSubscriptionId,
          stripeCustomerId: row.stripeCustomerId,
          proUntil: row.proUntil ?? null,
        };
      },
      ...buildProStripeGuardDeps(),
      apiKeyId: auth.ctx.apiKeyId,
      resolver: deps.resolver === undefined ? createProUsdcChainResolver() : deps.resolver,
      verifyPayment: deps.verifyPayment,
      settlePayment: deps.settlePayment,
      cdpConfigured: deps.cdpConfigured,
      ownWalletContext: deps.ownWalletContext,
      clockMs: deps.nowMs ?? Date.now,
    };
    const ctx = buildProCtx(request, coreDeps);
    const header = request.headers.get("PAYMENT-SIGNATURE");
    // await して返す。待たずに返すと、中の失敗が下の catch に届かず、払った人に何も言わない 500 になる。
    if (!header) return await handleProUsdcUnsigned(ctx);
    return await handleProUsdcSigned(ctx, header);
  } catch (error) {
    return unavailable(error, request.headers.has("PAYMENT-SIGNATURE"));
  }
}