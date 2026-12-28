import { NextRequest, NextResponse } from "next/server";
import { publicRateLimit } from "@/lib/api/public-route";
import { isValidAddress } from "@/lib/chain/client";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { handleSchemePaidCore } from "@/lib/paid-check/base-core";
import { withPaidKeyGate, type PaidKeyGate } from "@/lib/paid-check/key-gate";
import { RWA_PAID_USDG_ROUTE, routeChainResolver, routePaymentStore } from "@/lib/paid-check/route-store";
import { createUsdgChainResolver } from "@/lib/paid-check/usdg-chain-resolver";
import { USDG_SCHEME } from "@/lib/paid-check/usdg-scheme";
import { RWA_CHAIN_READ_START_BY_MS, RWA_SETTLE_START_BY_MS, rwaFactsAnswer, rwaResponders } from "@/lib/rwa-paid";
import { RWA_CHAIN_ID } from "../../../../../../../../packages/rwa/config";
import { rwaUsdgLaneClosedBody, rwaUsdgLaneOpen } from "@/lib/rwa-usdg-lane";
import { paymentRequired, paymentRequirements } from "../../../../../../../../packages/rwa/x402";

/**
 * GET /api/v1/rwa/paid/facts/:address?chain=4663 — the same facts JSON as
 * /api/v1/rwa/facts, paid per call over x402 v2 in USDG on Robinhood Chain
 * (SPEC patch 017). The free route is unchanged and stays free.
 *
 * Without PAYMENT-SIGNATURE: 402 with PAYMENT-REQUIRED (base64 JSON) and the
 * same object as the body. With it: check the terms and the signature here,
 * verify at the facilitator, build the record, settle, answer 200 with
 * PAYMENT-RESPONSE. The record is built before the money moves, so a request
 * that ends in 404/503 is not charged. The payment is a row in
 * payment_authorizations (src/lib/paid-check/base-core.ts, 2026-12-23): the same
 * signature sent again gets the record, also after its deadline, and is settled
 * once. A settle that answers "failed" for a reason that can come after the
 * broadcast is checked on chain; until the chain decides, the answer is 202
 * payment_unconfirmed. A settle that times out answers 200 with the record and
 * `X-Payment-Status: unknown` instead of a receipt.
 *
 * A wallet too large to rebuild in one request is an answer, not a failure: 422
 * wallet_too_large with the same body as the free route plus charged:false,
 * never settled and not logged as an error.
 */

type RouteContext = { params: Promise<{ address: string }> };

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const EXPOSED = "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Payment-Status, X-Facts-Hash";

export async function GET(request: NextRequest, context: RouteContext) {
  return withPaidKeyGate(request, "header", (keyGate) => getPaidUsdgFacts(request, context, keyGate));
}

async function getPaidUsdgFacts(request: NextRequest, context: RouteContext, keyGate: PaidKeyGate): Promise<Response> {
  const started = Date.now();
  const gate = await publicRateLimit(request, "rwa-paid-facts", 60, 60_000);
  if (!gate.ok) return gate.response;

  const { address } = await context.params;
  if (!isValidAddress(address)) {
    return NextResponse.json({ error: "invalid_address" }, { status: 400, headers: gate.headers });
  }
  const chain = request.nextUrl.searchParams.get("chain") ?? String(RWA_CHAIN_ID);
  if (chain !== String(RWA_CHAIN_ID)) {
    return NextResponse.json({ error: "invalid_address", detail: `chain must be ${RWA_CHAIN_ID}` }, { status: 400, headers: gate.headers });
  }
  if (!rwaUsdgLaneOpen()) {
    return NextResponse.json(rwaUsdgLaneClosedBody(request.nextUrl.origin, address), {
      status: 503,
      headers: { ...gate.headers, "Cache-Control": "no-store" },
    });
  }

  const resourceUrl = `${request.nextUrl.origin}${request.nextUrl.pathname}`;
  const r = rwaResponders((error) => paymentRequired(resourceUrl, error), gate.headers, EXPOSED);

  const header = request.headers.get("PAYMENT-SIGNATURE");
  if (!header) return r.payment402(request, "PAYMENT-SIGNATURE header is required");

  const req = paymentRequirements();
  return handleSchemePaidCore(
    {
      request,
      paymentSig: header,
      amount: req.amount,
      resourceUrl,
      bindingUrl: `${request.nextUrl.origin}/api/v1/rwa/paid/facts/${address.toLowerCase()}`,
      req,
      merge: {},
      started,
      now: Date.now,
      settleStartBy: RWA_SETTLE_START_BY_MS,
      chainReadStartBy: RWA_CHAIN_READ_START_BY_MS,
      withholdOnFailedSettle: true,
      ledgerRoute: RWA_PAID_USDG_ROUTE,
      r,
      refuseNewPayment: keyGate.refuseNewPayment,
      deps: { store: await routePaymentStore(), resolver: routeChainResolver(createUsdgChainResolver), buildAnswer: () => rwaFactsAnswer(address, started, gate.headers) },
    },
    USDG_SCHEME,
  );
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
