// ============================================================
// 売り手枠の入口。402、settle、同じ署名の再送、失われた応答の読み直し。
// 入口: handleSellerPlan。呼び手: seller-plan-handler と tests/seller-plan.test.ts。
// 注意: 示していない host は settle しない。値段・payTo・network は terms の固定値。
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import { getAddress } from "viem";

import { b64json, checkSignature, parsePaymentHeader, type BasePaymentPayload } from "@/lib/x402/base-usdc";
import { cdpConfigured, settlePayment, verifyPayment, type SettleOutcome, type VerifyResult } from "@/lib/x402/cdp-facilitator";
import { authHash, authorizationKey, type AuthorizationKey, type Eip3009Authorization } from "@/lib/payments/core/identity";
import { classifyCdpSettle } from "@/lib/payments/core/cdp-port";
import type { ChainAuthorization, ChainResolver } from "@/lib/payments/core/resolve";
import { isOwnOveragePayer } from "@/lib/paid-check/ledger";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { parseSellerHostParam } from "@/lib/sellers/host";

import { PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC, PRO_USDC_MAX_WINDOW_SEC } from "./pro-usdc-plan";
import { confirmSellerPlanChallenge, issueSellerPlanChallenge, sellerPlanSafeFetch } from "./seller-plan-proof";
import type { SellerAuthRow, SellerPlanStore } from "./seller-plan-store";
import {
  SELLER_PLAN_NETWORK,
  SELLER_PLAN_PERIOD_DAYS,
  SELLER_PLAN_PRICE_ATOMIC,
  sellerPlanRequirements,
  sellerPlanResourceUrl,
} from "./seller-plan-terms";

const noStore = { "Cache-Control": "no-store" } as const;
const EXPOSE = "WWW-Authenticate, PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Payment-Status";

export type SellerFetch = (url: string, init?: RequestInit) => Promise<Response>;

export type SellerPlanDeps = {
  store: SellerPlanStore;
  nowMs?: () => number;
  verifyPayment?: (payment: BasePaymentPayload, resourceUrl: string, fetchImpl: typeof fetch, requirements: ReturnType<typeof sellerPlanRequirements>, opts: { bazaar: boolean }) => Promise<VerifyResult>;
  settlePayment?: (payment: BasePaymentPayload, resourceUrl: string, fetchImpl: typeof fetch, requirements: ReturnType<typeof sellerPlanRequirements>, opts: { bazaar: boolean }) => Promise<SettleOutcome>;
  cdpConfigured?: () => boolean;
  isOwnWallet?: (payer: string) => Promise<boolean>;
  resolver?: ChainResolver | null;
  fetchImpl?: SellerFetch;
};

type Ctx = { deps: SellerPlanDeps; now: () => number; host: string };

type Intake = { payment: BasePaymentPayload; auth: Eip3009Authorization; key: AuthorizationKey; hash: string };

function json(body: unknown, status: number, headers: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, { status, headers: { ...noStore, ...headers } });
}

function challengeBody(host: string | null, error?: string) {
  return {
    x402Version: 2 as const,
    ...(error ? { error } : {}),
    resource: {
      url: sellerPlanResourceUrl(host),
      description:
        "30 days of the vet402 seller plan for the host in this URL. 99 USDC on Base (eip155:8453), scheme exact, no automatic renewal.",
      mimeType: "application/json",
      serviceName: "vet402 seller plan",
    },
    accepts: [sellerPlanRequirements()],
  };
}

export function sellerPlanPaymentRequired(host: string | null, error?: string): NextResponse {
  const body = challengeBody(host, error);
  return json(body, 402, { "Access-Control-Expose-Headers": EXPOSE, "PAYMENT-REQUIRED": b64json(body) });
}

async function refuse402(host: string | null, reason: string): Promise<NextResponse> {
  const res = sellerPlanPaymentRequired(host, reason);
  const body = await res.clone().json();
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "no-store");
  headers.delete("content-length");
  return NextResponse.json({ ...body, charged: false }, { status: 402, headers });
}

function readHost(request: NextRequest): { host: string | null } | { error: "host_invalid" } {
  const raw = request.nextUrl.searchParams.get("host");
  if (raw === null || raw.trim() === "") return { host: null };
  const host = parseSellerHostParam(raw);
  if (!host) return { error: "host_invalid" };
  return { host };
}

function nowOf(deps: SellerPlanDeps): number {
  return (deps.nowMs ?? Date.now)();
}

function intakeOf(payment: BasePaymentPayload): Intake {
  const auth = (payment.payload as { authorization: Eip3009Authorization }).authorization;
  const key = authorizationKey(SELLER_PLAN_NETWORK, auth);
  return { payment, auth, key, hash: authHash(auth) };
}

async function ownWallet(deps: SellerPlanDeps, payer: string): Promise<boolean> {
  if (deps.isOwnWallet) return deps.isOwnWallet(payer);
  return isOwnOveragePayer({ network: SELLER_PLAN_NETWORK, payer }, null);
}

function chainAuth(row: SellerAuthRow): ChainAuthorization {
  return {
    network: row.network,
    payer: row.payer,
    nonce: row.nonce,
    payTo: row.payTo,
    valueAtomic: row.valueAtomic,
    validAfter: row.validAfter,
    validBefore: row.validBefore,
  };
}

async function grantResponse(c: Ctx, key: AuthorizationKey, tx: string, paymentResponse: string | null, first: boolean): Promise<NextResponse> {
  const granted = await c.deps.store.grantIfNeeded(key, new Date(c.now()).toISOString(), SELLER_PLAN_PERIOD_DAYS);
  if (!granted) return json({ error: "seller_plan_pending", charged: true, tx }, 503, { "Retry-After": "2" });
  const headers: Record<string, string> = {
    "Access-Control-Expose-Headers": EXPOSE,
    "X-Payment-Status": first || granted.extended ? "settled" : "already_settled",
  };
  if (paymentResponse) headers["PAYMENT-RESPONSE"] = paymentResponse;
  return json(
    {
      ok: true,
      plan: "seller",
      host: c.host,
      period_end: granted.periodEnd,
      extended: granted.extended,
      tx,
      days: SELLER_PLAN_PERIOD_DAYS,
      renews: false,
    },
    200,
    headers,
  );
}

function waitUnknown(): NextResponse {
  return json(
    {
      error: "seller_plan_pending",
      charged: "unknown",
      detail: "Do not pay again. Send the same signature to read the result. A new signature is a second payment.",
    },
    202,
  );
}

async function chainDecision(c: Ctx, row: SellerAuthRow): Promise<NextResponse | null> {
  const resolver = c.deps.resolver;
  if (!resolver) return null;
  const resolved = await resolver.resolve(chainAuth(row));
  if (resolved.kind === "failed") {
    await c.deps.store.markFailed(row, resolved.reason);
    return refuse402(c.host, resolved.reason);
  }
  if (resolved.kind !== "settled") return null;
  const payer = getAddress(row.payer);
  await c.deps.store.resolveSettled(row, resolved.tx.toLowerCase(), await ownWallet(c.deps, payer));
  return grantResponse(c, row, resolved.tx.toLowerCase(), null, false);
}

async function claimAndSettle(c: Ctx, intake: Intake): Promise<NextResponse> {
  if (!(await c.deps.store.markSettling(intake.key))) {
    const row = await c.deps.store.get(intake.key);
    if (row) return continueRow(c, intake, row);
    return json({ error: "temporarily_unavailable", charged: false }, 503, { "Retry-After": "2" });
  }
  const outcome = await (c.deps.settlePayment ?? settlePayment)(
    intake.payment,
    sellerPlanResourceUrl(c.host),
    fetch,
    sellerPlanRequirements(),
    { bazaar: false },
  );
  const signal = classifyCdpSettle(outcome);
  if (signal.kind === "rejected_pre_record") {
    await c.deps.store.finishReleased(intake.key, signal.reason);
    return refuse402(c.host, signal.reason);
  }
  if (signal.kind === "unknown") {
    await c.deps.store.finishPending(intake.key, signal.reason ?? signal.detail);
    return json({ error: "settlement_unknown", charged: "unknown" }, 503, { "Retry-After": "2" });
  }
  const tx = signal.result.transaction.toLowerCase();
  const paymentResponse = b64json(signal.result);
  try {
    const payer = getAddress(intake.auth.from);
    await c.deps.store.finishSettled(intake.key, tx, paymentResponse, await ownWallet(c.deps, payer));
  } catch (error) {
    logServerErrorSafe("seller_plan_record_failed", error);
    return json({ error: "seller_plan_pending", charged: true, tx }, 503, { "Retry-After": "2" });
  }
  return grantResponse(c, intake.key, tx, paymentResponse, true);
}

async function continueRow(c: Ctx, intake: Intake, row: SellerAuthRow): Promise<NextResponse> {
  if (row.host !== c.host) return json({ error: "payment_already_used", charged: false }, 409);
  if (row.authHash !== intake.hash) return json({ error: "authorization_conflict", charged: false }, 409);
  if (row.state === "settled" && row.tx) return grantResponse(c, intake.key, row.tx, row.paymentResponse, false);
  if (row.state === "failed") return refuse402(c.host, row.failureReason ?? "payment_failed");
  if (row.state === "released") return refuse402(c.host, row.failureReason ?? "payment_released");
  const decided = await chainDecision(c, row);
  if (decided) return decided;
  if (row.settleCalls > 0 || row.state === "pending" || row.state === "settling") return waitUnknown();
  return claimAndSettle(c, intake);
}

async function openAndSettle(c: Ctx, intake: Intake): Promise<NextResponse> {
  if (!(c.deps.cdpConfigured ?? cdpConfigured)()) {
    return json({ error: "facilitator_unconfigured", charged: false }, 503);
  }
  try {
    const verified = await (c.deps.verifyPayment ?? verifyPayment)(
      intake.payment,
      sellerPlanResourceUrl(c.host),
      fetch,
      sellerPlanRequirements(),
      { bazaar: false },
    );
    if (!verified.isValid) return refuse402(c.host, verified.invalidReason ?? "payment_invalid");
  } catch {
    return json({ error: "facilitator_unavailable", charged: false }, 502);
  }
  const requirements = sellerPlanRequirements();
  const inserted = await c.deps.store.insertReceived({
    ...intake.key,
    authHash: intake.hash,
    host: c.host,
    payTo: requirements.payTo.toLowerCase(),
    valueAtomic: SELLER_PLAN_PRICE_ATOMIC,
    validAfter: Number(intake.auth.validAfter),
    validBefore: Number(intake.auth.validBefore),
  });
  if (!inserted) {
    const row = await c.deps.store.get(intake.key);
    if (!row) return json({ error: "temporarily_unavailable", charged: false }, 503, { "Retry-After": "1" });
    return continueRow(c, intake, row);
  }
  return claimAndSettle(c, intake);
}

export async function handleSellerPlan(request: NextRequest, deps: SellerPlanDeps): Promise<NextResponse> {
  const now = () => nowOf(deps);
  const read = readHost(request);
  if ("error" in read) return json({ error: "host_invalid", charged: false }, 400);
  const header = request.headers.get("PAYMENT-SIGNATURE");
  if (read.host && !(await deps.store.proven(read.host))) {
    return json({ error: "host_not_proven", charged: false }, 403);
  }
  if (!header) return sellerPlanPaymentRequired(read.host);
  if (!read.host) return json({ error: "host_required", charged: false }, 400);

  const nowSec = Math.floor(now() / 1000);
  let payment: BasePaymentPayload;
  try {
    payment = parsePaymentHeader(header, nowSec, sellerPlanRequirements());
  } catch (error) {
    const reason = error instanceof Error ? error.message : "payment_invalid";
    return refuse402(read.host, reason);
  }
  const intake = intakeOf(payment);
  const auth = intake.auth;
  if (Number(auth.validBefore) > nowSec + PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC) return refuse402(read.host, "valid_before_too_late");
  if (Number(auth.validBefore) - Number(auth.validAfter) > PRO_USDC_MAX_WINDOW_SEC) return refuse402(read.host, "authorization_window_too_long");
  if (!(await checkSignature(payment))) return refuse402(read.host, "signature_does_not_match_from");

  const c: Ctx = { deps, now, host: read.host };
  const existing = await deps.store.get(intake.key);
  if (existing) return continueRow(c, intake, existing);
  return openAndSettle(c, intake);
}

export async function handleSellerPlanProof(
  _request: NextRequest,
  deps: SellerPlanDeps,
  input: { host: string },
): Promise<NextResponse> {
  const host = parseSellerHostParam(input.host);
  if (!host) return json({ error: "host_invalid", charged: false }, 400);
  const issued = await issueSellerPlanChallenge(deps.store, host, nowOf(deps));
  return json({ host, token: issued.token, well_known_url: issued.wellKnownUrl, expires_at: issued.expiresAt }, 200);
}

export async function handleSellerPlanProofConfirm(
  _request: NextRequest,
  deps: SellerPlanDeps,
  input: { host: string },
): Promise<NextResponse> {
  const host = parseSellerHostParam(input.host);
  if (!host) return json({ error: "host_invalid", charged: false }, 400);
  const ok = await confirmSellerPlanChallenge(deps.store, host, nowOf(deps), deps.fetchImpl ?? sellerPlanSafeFetch);
  if (!ok) return json({ error: "host_not_proven", charged: false }, 403);
  return json({ ok: true, host }, 200);
}
