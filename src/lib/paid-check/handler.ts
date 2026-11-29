import { NextRequest, NextResponse } from "next/server";
import { handleCheck } from "@/lib/api/check-handler";
import { publicRateLimit } from "@/lib/api/public-route";
import { mcpDeps } from "@/lib/mcp/deps";
import {
  BadPayment,
  b64json,
  checkSignature,
  parsePaymentHeader,
  paymentRequirements,
  type BasePaymentPayload,
} from "@/lib/x402/base-usdc";
import { cdpConfigured, payerOf, settlePayment, verifyPayment } from "@/lib/x402/cdp-facilitator";
import { buildMppSolanaChallenge } from "./mpp-challenge";
import { paidCheckX402Body, paidCheckX402Headers } from "./x402-response";
import { verifyMppPushPayment, type MppVerifyDeps } from "./mpp-verify";
import { claimMppSignature } from "./ledger";
import { recordOveragePayment } from "./ledger";
import { paidCheckConfigured, paidCheckPriceAtomic, paidCheckRails } from "./config";
import { logServerErrorSafe } from "@/lib/util/log-safe";

/**
 * Same rule as the RWA paid route: past this point a settle (up to 15 s at the
 * facilitator) could be cut off by the function time limit (maxDuration 60 s),
 * leaving a payment taken and no answer. So nothing is settled or claimed after it.
 */
export const PAID_CHECK_SETTLE_START_BY_MS = 38_000;

function tooSlow(): NextResponse {
  return NextResponse.json(
    { error: "too_slow_retry", charged: false },
    { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "1" } },
  );
}

const EXPOSE =
  "WWW-Authenticate, PAYMENT-REQUIRED, PAYMENT-RESPONSE, Payment-Receipt, X-Payment-Status";

function exposeHeaders(extra: Record<string, string>): Record<string, string> {
  return {
    "Cache-Control": "no-store",
    "Access-Control-Expose-Headers": EXPOSE,
    ...extra,
  };
}

function payment402(
  request: NextRequest,
  rateHeaders: Record<string, string>,
  error?: string,
): NextResponse {
  const rails = paidCheckRails();
  const resourceUrl = `${request.nextUrl.origin}${request.nextUrl.pathname}${request.nextUrl.search}`;
  const amount = paidCheckPriceAtomic();
  const headers: Record<string, string> = { ...rateHeaders, ...exposeHeaders({}) };

  if (rails.solana) {
    headers["WWW-Authenticate"] = buildMppSolanaChallenge(rails.solana, amount).wwwAuthenticate;
  }

  if (rails.base) {
    const body = paidCheckX402Body(resourceUrl, rails.base.payTo, error);
    Object.assign(headers, paidCheckX402Headers(body));
    const jsonBody = error ? { ...body, charged: false } : body;
    return NextResponse.json(jsonBody, { status: 402, headers });
  }

  return NextResponse.json(error ? { error, charged: false } : { error: "payment_required" }, { status: 402, headers });
}

async function attachChargedFalse(res: Response): Promise<Response> {
  const body = await res.clone().json().catch(() => ({}));
  const merged = { ...(typeof body === "object" && body !== null ? body : {}), charged: false };
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(merged, { status: res.status, headers });
}

/** Copy the free route's headers (signature, license, retrieved-at) and add the payment ones. */
function answerHeaders(answer: Response, extra: Record<string, string>): Headers {
  const headers = new Headers(answer.headers);
  headers.delete("content-length");
  for (const [k, v] of Object.entries(exposeHeaders(extra))) headers.set(k, v);
  return headers;
}

/** A URL with no record gets the same "no verdict" answer as the free route, and no charge. */
function isNoRecordAnswer(body: unknown): boolean {
  return typeof body === "object" && body !== null && (body as { not_in_catalog?: unknown }).not_in_catalog === true;
}

export type PaidCheckHandlerDeps = {
  handleCheck?: typeof handleCheck;
  mppVerifyDeps?: (rails: ReturnType<typeof paidCheckRails>) => MppVerifyDeps;
  verifyPayment?: typeof verifyPayment;
  settlePayment?: typeof settlePayment;
  recordOverage?: typeof recordOveragePayment;
};

export async function handlePaidCheck(
  request: NextRequest,
  deps: PaidCheckHandlerDeps = {},
  opts: { ignorePayment?: boolean; nowMs?: () => number } = {},
): Promise<NextResponse> {
  const now = opts.nowMs ?? Date.now;
  const started = now();
  const rails = paidCheckRails();
  if (!paidCheckConfigured(rails)) {
    return NextResponse.json(
      { error: "paid_check_not_configured" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const paymentSig = request.headers.get("PAYMENT-SIGNATURE");
  const authPayment = request.headers.get("Authorization");
  // HEAD never takes a payment: a settled charge must always come with a body.
  const hasMpp = !opts.ignorePayment && !!authPayment?.startsWith("Payment ");
  const hasX402 = !opts.ignorePayment && !!paymentSig;

  if (!hasMpp && !hasX402) {
    const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
    if (!gate.ok) return gate.response as NextResponse;
    return payment402(request, gate.headers);
  }

  const check = deps.handleCheck ?? handleCheck;
  const checkDeps = mcpDeps();
  const resourceUrl = `${request.nextUrl.origin}${request.nextUrl.pathname}${request.nextUrl.search}`;
  const amount = paidCheckPriceAtomic();

  if (hasX402 && rails.base) {
    const req = paymentRequirements({ amount, payTo: rails.base.payTo });
    let payment: BasePaymentPayload;
    try {
      payment = parsePaymentHeader(paymentSig!, undefined, req);
    } catch (err) {
      if (err instanceof BadPayment) {
        const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
        const rh = gate.ok ? gate.headers : {};
        return payment402(request, rh, err.reason);
      }
      throw err;
    }

    if (!(await checkSignature(payment))) {
      const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
      const rh = gate.ok ? gate.headers : {};
      return payment402(request, rh, "signature_does_not_match_from");
    }

    if (!cdpConfigured()) {
      return NextResponse.json({ error: "facilitator_unconfigured", charged: false }, { status: 503, headers: exposeHeaders({}) });
    }

    try {
      const verified = await (deps.verifyPayment ?? verifyPayment)(payment, resourceUrl, fetch, req, { bazaar: false });
      if (!verified.isValid) {
        const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
        const rh = gate.ok ? gate.headers : {};
        return payment402(request, rh, verified.invalidReason ?? "payment_invalid");
      }
    } catch (err) {
      logServerErrorSafe("paid_check_verify", err);
      return NextResponse.json({ error: "facilitator_unavailable", charged: false }, { status: 502, headers: exposeHeaders({}) });
    }

    const answer = await check(request, checkDeps);
    if (answer.status !== 200) {
      return attachChargedFalse(answer) as Promise<NextResponse>;
    }
    const answerBody = await answer.clone().json();
    if (isNoRecordAnswer(answerBody)) {
      return attachChargedFalse(answer) as Promise<NextResponse>;
    }

    if (now() - started > PAID_CHECK_SETTLE_START_BY_MS) return tooSlow();
    const outcome = await (deps.settlePayment ?? settlePayment)(payment, resourceUrl, fetch, req, { bazaar: false });
    if (outcome.kind === "failed") {
      const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
      const rh = gate.ok ? gate.headers : {};
      return payment402(request, rh, outcome.result.errorReason ?? "settlement_failed");
    }

    if (outcome.kind === "unknown") {
      // Same as the RWA route: answer, but leave a trace to reconcile by hand.
      logServerErrorSafe("paid_check_settle_unknown", new Error(outcome.detail));
    }
    const extra: Record<string, string> = { "X-Payment-Status": outcome.kind === "settled" ? "settled" : "unknown" };
    if (outcome.kind === "settled") {
      extra["PAYMENT-RESPONSE"] = b64json(outcome.result);
      const tx = outcome.result.transaction;
      const payer = payerOf(outcome.result);
      await (deps.recordOverage ?? recordOveragePayment)({
        network: outcome.result.network ?? "eip155:8453",
        rail: "x402",
        payer,
        amountAtomic: amount,
        tx,
      });
    }
    return new NextResponse(await answer.text(), { status: 200, headers: answerHeaders(answer, extra) });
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
      const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
      const rh = gate.ok ? gate.headers : {};
      return payment402(request, rh, verified.error);
    }

    // The signature is claimed only after the answer is ready, as the last step
    // before replying. A request cut off earlier leaves the payment unused, so the
    // same credential can still buy the answer before the challenge expires.
    const answer = await check(request, checkDeps);
    if (answer.status !== 200 || isNoRecordAnswer(await answer.clone().json().catch(() => null))) {
      return attachChargedFalse(answer) as Promise<NextResponse>;
    }
    if (now() - started > PAID_CHECK_SETTLE_START_BY_MS) return tooSlow();
    const claimed = await (mppDeps.claimSignature ?? claimMppSignature)(verified.signature);
    if (!claimed) {
      const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
      const rh = gate.ok ? gate.headers : {};
      return payment402(request, rh, "signature_reused");
    }

    const receipt = {
      method: "solana",
      intent: "charge",
      transaction: verified.signature,
      payer: verified.payer,
      amount: verified.amount,
      recipient: verified.recipient,
    };
    await (deps.recordOverage ?? recordOveragePayment)({
      network: verified.network,
      rail: "mpp",
      payer: verified.payer,
      amountAtomic: verified.amount,
      tx: verified.signature,
    });
    return new NextResponse(await answer.text(), {
      status: 200,
      headers: answerHeaders(answer, {
        "X-Payment-Status": "settled",
        "Payment-Receipt": Buffer.from(JSON.stringify(receipt)).toString("base64url"),
      }),
    });
  }

  const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
  const rh = gate.ok ? gate.headers : {};
  return payment402(request, rh, "payment_rail_mismatch");
}