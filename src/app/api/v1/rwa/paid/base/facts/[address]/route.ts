import { NextRequest, NextResponse } from "next/server";
import { publicRateLimit } from "@/lib/api/public-route";
import { isValidAddress } from "@/lib/chain/client";
import { apiMethodNotAllowed, headFromGet } from "@/lib/api/method-not-allowed";
import { applyPaidCors, paidCorsOptionsResponse, withPaidCors } from "@/lib/api/paid-cors";
import { handleBasePaidCore } from "@/lib/paid-check/base-core";
import { withPaidKeyGate, type PaidKeyGate } from "@/lib/paid-check/key-gate";
import { RWA_PAID_BASE_ROUTE, routeChainResolver, routePaymentStore } from "@/lib/paid-check/route-store";
import { createPaidCheckChainResolver } from "@/lib/paid-check/chain-resolver";
import { RWA_CHAIN_READ_START_BY_MS, RWA_SETTLE_START_BY_MS, rwaFactsAnswer, rwaResponders } from "@/lib/rwa-paid";
import { paymentRequired, paymentRequirements } from "@/lib/x402/base-usdc";
import { signatureRefusal } from "@/lib/x402/next-step";
import { RWA_CHAIN_ID } from "../../../../../../../../../packages/rwa/config";

/**
 * GET /api/v1/rwa/paid/base/facts/:address?chain=4663 — same facts JSON as the free
 * route, paid per call over x402 v2 in USDC on Base (eip155:8453) via the CDP facilitator.
 * The payment runs through src/lib/paid-check/base-core.ts (2026-12-23), like the USDG lane.
 */

type RouteContext = { params: Promise<{ address: string }> };

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const EXPOSED = "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Payment-Status, X-Facts-Hash, X-Bazaar-Status";

export async function GET(request: NextRequest, context: RouteContext) {
  return withPaidCors(request, () => gatedPaidBaseFacts(request, context));
}

const gatedPaidBaseFacts = (request: NextRequest, context: RouteContext) =>
  withPaidKeyGate(request, "header", (keyGate) => getPaidBaseFacts(request, context, keyGate));

async function getPaidBaseFacts(request: NextRequest, context: RouteContext, keyGate: PaidKeyGate): Promise<Response> {
  const started = Date.now();
  const gate = await publicRateLimit(request, "rwa-paid-base-facts", 60, 60_000);
  if (!gate.ok) return gate.response;

  const { address } = await context.params;
  if (!isValidAddress(address)) {
    return NextResponse.json({ error: "invalid_address" }, { status: 400, headers: gate.headers });
  }
  const chain = request.nextUrl.searchParams.get("chain") ?? String(RWA_CHAIN_ID);
  if (chain !== String(RWA_CHAIN_ID)) {
    return NextResponse.json({ error: "invalid_address", detail: `chain must be ${RWA_CHAIN_ID}` }, { status: 400, headers: gate.headers });
  }
  const resourceUrl = `${request.nextUrl.origin}${request.nextUrl.pathname}`;
  const r = rwaResponders((error) => paymentRequired(resourceUrl, error), gate.headers, EXPOSED);

  const header = request.headers.get("PAYMENT-SIGNATURE");
  if (!header) return r.payment402(request, "PAYMENT-SIGNATURE header is required");

  const req = paymentRequirements();
  return handleBasePaidCore({
    request,
    paymentSig: header,
    amount: req.amount,
    resourceUrl,
    bindingUrl: `${request.nextUrl.origin}/api/v1/rwa/paid/base/facts/${address.toLowerCase()}`,
    req,
    merge: {},
    started,
    now: Date.now,
    settleStartBy: RWA_SETTLE_START_BY_MS,
    chainReadStartBy: RWA_CHAIN_READ_START_BY_MS,
    withholdOnFailedSettle: true,
    mismatchReason: (payment) => {
      const pl = payment.payload as { signature?: unknown; authorization: { from: string } };
      return signatureRefusal(pl.authorization, pl.signature);
    },
    ledgerRoute: RWA_PAID_BASE_ROUTE,
    r,
    refuseNewPayment: keyGate.refuseNewPayment,
    deps: { store: await routePaymentStore(), resolver: routeChainResolver(createPaidCheckChainResolver), buildAnswer: () => rwaFactsAnswer(address, started, gate.headers) },
  });
}

const ALLOWED = ["GET", "HEAD", "OPTIONS"] as const;

export function OPTIONS() {
  return paidCorsOptionsResponse("GET, HEAD, OPTIONS");
}

const methodNotAllowed = () => applyPaidCors(apiMethodNotAllowed(ALLOWED));
export const POST = methodNotAllowed;
export const PUT = methodNotAllowed;
export const PATCH = methodNotAllowed;
export const DELETE = methodNotAllowed;
export const HEAD = headFromGet((request: NextRequest, context: RouteContext) =>
  withPaidCors(request, () => gatedPaidBaseFacts(request, context)),
);
