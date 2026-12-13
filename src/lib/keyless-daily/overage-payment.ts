import { NextRequest, NextResponse } from "next/server";
import {
  BadPayment,
  b64json,
  checkSignature,
  parsePaymentHeader,
  paymentRequirements,
  type BasePaymentPayload,
} from "@/lib/x402/base-usdc";
import { cdpConfigured, payerOf, settlePayment, verifyPayment } from "@/lib/x402/cdp-facilitator";
import { buildMppSolanaChallenge } from "@/lib/paid-check/mpp-challenge";
import { paidCheckRails } from "@/lib/paid-check/config";
import { verifyMppPushPayment, type MppVerifyDeps } from "@/lib/paid-check/mpp-verify";
import { claimMppSignature, recordOveragePayment } from "@/lib/paid-check/ledger";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { isNoVerdictAnswer } from "@/lib/api/no-verdict-answer";
import type { ClientUsageRoute } from "@/lib/api/client-usage";
import { keylessDailyLimitFields } from "./limit-body";
import { recordPaidSameDayIfLimited } from "./limit-ref";
import { dailyLimitUsageRoute } from "./limit-route";
import { overagePriceAtomic } from "./config";
import { overageExposeHeaders, overageResource, overageX402Body, overageX402Headers } from "./x402-response";

function payment402(request: NextRequest, rateHeaders: Record<string, string>, error?: string): NextResponse {
  const rails = paidCheckRails();
  const resourceUrl = `${request.nextUrl.origin}${request.nextUrl.pathname}`;
  const amount = overagePriceAtomic();
  const limitFields = keylessDailyLimitFields(true);
  const headers: Record<string, string> = { ...rateHeaders, ...overageExposeHeaders() };

  if (rails.solana) {
    headers["WWW-Authenticate"] = buildMppSolanaChallenge(rails.solana, amount).wwwAuthenticate;
  }

  if (rails.base) {
    const body = { ...overageX402Body(resourceUrl, rails.base.payTo), ...limitFields, ...(error ? { error } : {}) };
    Object.assign(headers, overageX402Headers(body));
    return NextResponse.json({ ...body, charged: false }, { status: 402, headers });
  }

  return NextResponse.json({ ...limitFields, ...(error ? { error, charged: false } : { charged: false }) }, {
    status: 402,
    headers,
  });
}

async function attachChargedFalse(res: Response): Promise<Response> {
  const body = await res.clone().json().catch(() => ({}));
  const merged = { ...(typeof body === "object" && body !== null ? body : {}), charged: false };
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(merged, { status: res.status, headers });
}

function answerHeaders(answer: Response, extra: Record<string, string>): Headers {
  const headers = new Headers(answer.headers);
  headers.delete("content-length");
  for (const [k, v] of Object.entries(overageExposeHeaders(extra))) headers.set(k, v);
  return headers;
}

/**
 * The decision routes run with maxDuration 30 s. A settle can wait 15 s at the
 * facilitator, so with a 3 s margin nothing is settled or used up later than
 * 12 s after the route started (the clock starts at the route, not here).
 */
export const OVERAGE_SETTLE_START_BY_MS = 12_000;

/** 判定が無い 200 は無料のまま返す（not_in_catalog と network_unmatched。有料 check と同じ述語）。 */
async function isNoRecordAnswer(res: Response): Promise<boolean> {
  const body = await res.clone().json().catch(() => null);
  return isNoVerdictAnswer(body);
}

function tooSlow(): NextResponse {
  return NextResponse.json(
    { error: "too_slow_retry", charged: false },
    { status: 503, headers: { ...overageExposeHeaders(), "Retry-After": "1" } },
  );
}

/** 同じ日の支払いを数える route。gate の日の枠の行と同じく、呼ばれた口（台帳の名前ではない）。 */
function paidSameDayRoute(ledgerRoute: string): ClientUsageRoute {
  return dailyLimitUsageRoute(ledgerRoute);
}

export type OveragePaymentDeps = {
  nowMs?: () => number;
  /** When the route started handling the request (Date.now() clock). */
  startedAtMs?: number;
  verifyPayment?: typeof verifyPayment;
  settlePayment?: typeof settlePayment;
  recordOverage?: typeof recordOveragePayment;
  mppVerifyDeps?: (rails: ReturnType<typeof paidCheckRails>) => MppVerifyDeps;
};

export async function handleKeylessDailyOveragePayment(
  request: NextRequest,
  rateHeaders: Record<string, string>,
  ledgerRoute: string,
  answer: () => Promise<Response>,
  deps: OveragePaymentDeps = {},
): Promise<NextResponse> {
  const now = deps.nowMs ?? (() => Date.now());
  const started = deps.startedAtMs ?? now();
  const rails = paidCheckRails();
  const paymentSig = request.headers.get("PAYMENT-SIGNATURE");
  const authPayment = request.headers.get("Authorization");
  const hasMpp = authPayment?.startsWith("Payment ");
  const hasX402 = !!paymentSig;
  const resourceUrl = `${request.nextUrl.origin}${request.nextUrl.pathname}`;
  const amount = overagePriceAtomic();

  if (hasX402 && rails.base) {
    const req = paymentRequirements({ amount, payTo: rails.base.payTo });
    let payment: BasePaymentPayload;
    try {
      payment = parsePaymentHeader(paymentSig!, undefined, req);
    } catch (err) {
      if (err instanceof BadPayment) return payment402(request, rateHeaders, err.reason);
      throw err;
    }

    if (!(await checkSignature(payment))) {
      return payment402(request, rateHeaders, "signature_does_not_match_from");
    }

    if (!cdpConfigured()) {
      return NextResponse.json({ error: "facilitator_unconfigured", charged: false }, {
        status: 503,
        headers: overageExposeHeaders(),
      });
    }

    // CDP receives the route alone, not the resource the payer echoed (it may carry the caller's
    // query from an older 402). The resource is not part of the EIP-3009 signature; accepted and
    // payload stay as sent. verify and settle get the same object.
    const toFacilitator: BasePaymentPayload = { ...payment, resource: overageResource(resourceUrl) };

    try {
      const verified = await (deps.verifyPayment ?? verifyPayment)(toFacilitator, resourceUrl, fetch, req, { bazaar: false });
      if (!verified.isValid) {
        return payment402(request, rateHeaders, verified.invalidReason ?? "payment_invalid");
      }
    } catch (err) {
      logServerErrorSafe("keyless_daily_verify", err);
      return NextResponse.json({ error: "facilitator_unavailable", charged: false }, {
        status: 502,
        headers: overageExposeHeaders(),
      });
    }

    const res = await answer();
    if (res.status !== 200 || (await isNoRecordAnswer(res))) {
      return (await attachChargedFalse(res)) as NextResponse;
    }

    // No settle that the 30 s route limit could cut off (OVERAGE_SETTLE_START_BY_MS).
    if (now() - started > OVERAGE_SETTLE_START_BY_MS) return tooSlow();
    const outcome = await (deps.settlePayment ?? settlePayment)(toFacilitator, resourceUrl, fetch, req, { bazaar: false });
    if (outcome.kind === "failed") {
      return payment402(request, rateHeaders, outcome.result.errorReason ?? "settlement_failed");
    }

    if (outcome.kind === "unknown") {
      logServerErrorSafe("keyless_daily_settle_unknown", new Error(outcome.detail));
    }
    const extra: Record<string, string> = { "X-Payment-Status": outcome.kind === "settled" ? "settled" : "unknown" };
    if (outcome.kind === "settled") {
      extra["PAYMENT-RESPONSE"] = b64json(outcome.result);
      const tx = outcome.result.transaction;
      const payer = payerOf(outcome.result);
      await (deps.recordOverage ?? recordOveragePayment)(
        {
          network: outcome.result.network ?? "eip155:8453",
          rail: "x402",
          payer,
          amountAtomic: amount,
          tx,
        },
        undefined,
        ledgerRoute,
      );
      // 2026-12-13: settle の後に、同じ日に上限に当たっていた呼び手なら数える。応答の後に走り、応答・額・ヘッダは変えない。
      recordPaidSameDayIfLimited(request, paidSameDayRoute(ledgerRoute));
    }
    return new NextResponse(await res.text(), { status: 200, headers: answerHeaders(res, extra) });
  }

  if (hasMpp && rails.solana) {
    const mppDeps =
      deps.mppVerifyDeps?.(rails) ??
      ({
        secretKey: rails.solana.secretKey,
        expectedAmount: amount,
        expectedRecipient: rails.solana.recipient,
      } satisfies MppVerifyDeps);

    const verified = await verifyMppPushPayment(authPayment!, mppDeps);
    if ("error" in verified) {
      return payment402(request, rateHeaders, verified.error);
    }

    const res = await answer();
    if (res.status !== 200 || (await isNoRecordAnswer(res))) {
      return (await attachChargedFalse(res)) as NextResponse;
    }
    // The signature is used up only now, with the answer ready (same as the paid check).
    if (now() - started > OVERAGE_SETTLE_START_BY_MS) return tooSlow();
    if (!(await (mppDeps.claimSignature ?? claimMppSignature)(verified.signature))) {
      return payment402(request, rateHeaders, "signature_reused");
    }

    const receipt = {
      method: "solana",
      intent: "charge",
      transaction: verified.signature,
      payer: verified.payer,
      amount: verified.amount,
      recipient: verified.recipient,
    };
    await (deps.recordOverage ?? recordOveragePayment)(
      {
        network: verified.network,
        rail: "mpp",
        payer: verified.payer,
        amountAtomic: verified.amount,
        tx: verified.signature,
      },
      undefined,
      ledgerRoute,
    );
    // 2026-12-13: 署名を使い切った（settle と同じ）後に数える。応答の後に走り、応答は変えない。
    recordPaidSameDayIfLimited(request, paidSameDayRoute(ledgerRoute));
    return new NextResponse(await res.text(), {
      status: 200,
      headers: answerHeaders(res, {
        "X-Payment-Status": "settled",
        "Payment-Receipt": Buffer.from(JSON.stringify(receipt)).toString("base64url"),
      }),
    });
  }

  return payment402(request, rateHeaders, "payment_rail_mismatch");
}