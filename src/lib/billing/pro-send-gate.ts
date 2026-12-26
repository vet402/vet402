// ============================================================
// openSendGate、preflightCardRefusal を export する。
// USDC を送る直前の関所（設計 A〜C）と、行を作る前の先読み（設計 E）。
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import {
  CheckoutAlreadyCompleteError,
  type UsdcStripeGuardResult,
} from "./subscription-guard";
import type { PaymentRow, PaymentStore } from "@/lib/payments/core/store";
import type { AuthorizationKey } from "@/lib/payments/core/identity";

/** 関所の読み込みのあいだに、ほかの要求が行を進めたか。いまの claim の生きているリースは含めない（view に leaseToken は出ない）。 */
function rowMovedOnDuringGate(row: PaymentRow | null): row is PaymentRow {
  if (!row) return false;
  if (row.state === "settled" || row.state === "failed" || row.state === "pending") return true;
  if (row.state === "settling") return !row.leaseActive;
  return false;
}
import { PRO_USDC_SETTLE_START_BY_MS, STRIPE_PRO_ACTIVE_DETAIL } from "./pro-usdc-plan";
import type { ProAccount } from "./pro-usdc-core";

const noStore = { "Cache-Control": "no-store" } as const;

export function compedProAccount(account: Pick<ProAccount, "plan" | "stripeSubscriptionId" | "proUntil">): boolean {
  return account.plan === "pro" && !account.stripeSubscriptionId && !account.proUntil;
}

/** 鍵つき・鍵なし共通。読む手段はすべて必須。 */
export type SendGateReaders = {
  loadAccount: (accountId: string) => Promise<ProAccount | null>;
  expireStripeCheckouts: (customerId: string) => Promise<void>;
  stripeLivingCheck: (account: ProAccount) => Promise<UsdcStripeGuardResult>;
};

export type SendGateParams = {
  request: NextRequest;
  store: PaymentStore;
  key: AuthorizationKey;
  token: string;
  accountId: string;
  started: number;
  now: () => number;
  readers: SendGateReaders;
  json: (body: unknown, status: number, headers?: Record<string, string>) => NextResponse;
  attachChargedFalse: (res: Response, detail?: string | null) => Promise<NextResponse>;
  /** finishReleased に失敗したとき、行の状態に応じた答えを返す。 */
  answerRow: () => Promise<NextResponse>;
};

async function releaseLease(
  store: PaymentStore,
  key: AuthorizationKey,
  token: string,
  reason: string,
): Promise<boolean> {
  try {
    return await store.finishReleased(key, token, reason);
  } catch {
    return false;
  }
}

/** 耐久する拒否: 未送信のときだけ charged:false（uncharged が決める）。 */
async function refuseDurable(
  params: SendGateParams,
  releaseReason: string,
  body: unknown,
  status: number,
  headers: Record<string, string> = {},
  detail: string | null = null,
): Promise<NextResponse> {
  const released = await releaseLease(params.store, params.key, params.token, releaseReason);
  if (!released) return params.answerRow();
  const res = params.json(body, status, headers);
  return params.attachChargedFalse(res, detail);
}

/** 一時的な拒否: finishReleased のあとも charged:"unknown"。 */
async function refuseTransient(
  params: SendGateParams,
  releaseReason: string,
  body: Record<string, unknown>,
  status: number,
  headers: Record<string, string> = {},
): Promise<NextResponse> {
  await releaseLease(params.store, params.key, params.token, releaseReason);
  return params.json({ ...body, charged: "unknown" }, status, headers);
}

function livingBlockResponse(params: SendGateParams): Promise<NextResponse> {
  return refuseDurable(
    params,
    "card_side_refused",
    { error: "stripe_subscription_active", detail: STRIPE_PRO_ACTIVE_DETAIL },
    409,
  );
}

function unreadableResponse(params: SendGateParams): Promise<NextResponse> {
  return refuseTransient(
    params,
    "card_side_unreadable",
    { error: "stripe_unreadable" },
    503,
    { "Retry-After": "2" },
  );
}

function planBlockResponse(params: SendGateParams, plan: string): Promise<NextResponse> {
  return refuseDurable(params, "card_side_refused", { error: "already_on_plan", plan }, 409);
}

async function gateGet(params: SendGateParams): Promise<PaymentRow | null | "unreadable"> {
  try {
    return await params.store.get(params.key);
  } catch {
    return "unreadable";
  }
}

/**
 * markSending の直前に1回だけ呼ぶ関所（設計 A〜C）。
 * null を返したときだけ送ってよい。
 */
export async function openSendGate(params: SendGateParams): Promise<NextResponse | null> {
  const load = params.readers.loadAccount;
  if (!load) {
    return unreadableResponse(params);
  }
  let account: ProAccount | null;
  try {
    account = await load(params.accountId);
  } catch {
    return unreadableResponse(params);
  }
  if (!account) {
    return unreadableResponse(params);
  }
  if (account.plan === "scale") return planBlockResponse(params, "scale");
  if (compedProAccount(account)) return planBlockResponse(params, "pro");

  if (account.stripeCustomerId) {
    try {
      await params.readers.expireStripeCheckouts(account.stripeCustomerId);
    } catch (error) {
      if (error instanceof CheckoutAlreadyCompleteError) return livingBlockResponse(params);
      return unreadableResponse(params);
    }
    const afterExpire = await gateGet(params);
    if (afterExpire === "unreadable") return unreadableResponse(params);
    if (rowMovedOnDuringGate(afterExpire)) return params.answerRow();
  }

  let outcome: UsdcStripeGuardResult;
  try {
    const check = params.readers.stripeLivingCheck;
    outcome = check ? await check(account) : ({ blocked: true, kind: "unreadable" } as const);
  } catch {
    return unreadableResponse(params);
  }
  const afterLiving = await gateGet(params);
  if (afterLiving === "unreadable") return unreadableResponse(params);
  if (rowMovedOnDuringGate(afterLiving)) return params.answerRow();
  if (outcome.blocked && outcome.kind === "unreadable") {
    return unreadableResponse(params);
  }
  if (outcome.blocked && outcome.kind === "stripe_pro_active") return livingBlockResponse(params);

  if (params.now() - params.started > PRO_USDC_SETTLE_START_BY_MS) {
    return refuseTransient(params, "too_slow", { error: "too_slow_retry" }, 503, { "Retry-After": "1" });
  }

  return null;
}

/** 行を作る前の先読み（設計 E）。要求の始めに読んだ口座だけを使う。送ってよいとは決めない。 */
export async function preflightCardRefusal(input: {
  request: NextRequest;
  account: ProAccount;
  readers: SendGateReaders;
  json: SendGateParams["json"];
  attachChargedFalse: SendGateParams["attachChargedFalse"];
}): Promise<NextResponse | null> {
  const { account, readers } = input;
  if (account.plan === "scale") {
    return input.attachChargedFalse(input.json({ error: "already_on_plan", plan: "scale" }, 409));
  }
  if (compedProAccount(account)) {
    return input.attachChargedFalse(input.json({ error: "already_on_plan", plan: "pro" }, 409));
  }
  if (account.stripeCustomerId) {
    try {
      await readers.expireStripeCheckouts(account.stripeCustomerId);
    } catch (error) {
      if (error instanceof CheckoutAlreadyCompleteError) {
        return input.attachChargedFalse(input.json({ error: "stripe_subscription_active", detail: STRIPE_PRO_ACTIVE_DETAIL }, 409));
      }
      return input.json({ error: "stripe_unreadable", charged: "unknown" }, 503, { "Retry-After": "2" });
    }
  }
  const living = readers.stripeLivingCheck;
  let outcome: UsdcStripeGuardResult;
  try {
    outcome = living ? await living(account) : ({ blocked: true, kind: "unreadable" } as const);
  } catch {
    return input.json({ error: "stripe_unreadable", charged: "unknown" }, 503, { "Retry-After": "2" });
  }
  if (outcome.blocked && outcome.kind === "unreadable") {
    return input.json({ error: "stripe_unreadable", charged: "unknown" }, 503, { "Retry-After": "2" });
  }
  if (outcome.blocked && outcome.kind === "stripe_pro_active") {
    return input.attachChargedFalse(input.json({ error: "stripe_subscription_active", detail: STRIPE_PRO_ACTIVE_DETAIL }, 409));
  }
  return null;
}

export { noStore as proSendGateNoStore };