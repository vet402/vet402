// ============================================================
// PaidFindHandlerDeps、handlePaidFind を export する。
// 入口: PaidFindHandlerDeps、handlePaidFind。
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import { publicRateLimit } from "@/lib/api/public-route";
import { paidCheckRails } from "@/lib/paid-check/config";
import { handleBasePaidCore, type BaseCoreResponders } from "@/lib/paid-check/base-core";
import { withPaidKeyGate, type PaidKeyGate } from "@/lib/paid-check/key-gate";
import { checkSignature, paymentRequirements } from "@/lib/x402/base-usdc";
import type { PaymentStore } from "@/lib/payments/core/store";
import { createPgPaymentStore } from "@/lib/payments/core/store-pg";
import { PAID_FIND_ROUTE, paymentCoreBlocked, paymentCoreBlockedError, paymentCoreNotReadyResponse, paymentCoreStoreMode } from "@/lib/paid-check/route-store";
import type { ChainResolver } from "@/lib/payments/core/resolve";
import { createProUsdcChainResolver } from "@/lib/billing/pro-usdc-chain-resolver";
import { getDb } from "@/lib/db/client";
import { signerStepFor } from "@/lib/x402/next-step";
import { verifyPayment, settlePayment } from "@/lib/x402/cdp-facilitator";
import { signedJson } from "@/lib/signing/response-signature";
import { PAID_FIND_PRICE_ATOMIC, paidFindDiscovery } from "./bazaar";
import { paidFindX402Body, paidFindX402Headers } from "./x402-response";

/** paid/check と同じ。maxDuration 60 秒の内に settle を始める。 */
const SETTLE_START_BY_MS = 38_000;

const EXPOSE =
  "WWW-Authenticate, PAYMENT-REQUIRED, PAYMENT-RESPONSE, Payment-Receipt, X-Payment-Status, X-Bazaar-Status";

function exposeHeaders(extra: Record<string, string>): Record<string, string> {
  return { "Cache-Control": "no-store", "Access-Control-Expose-Headers": EXPOSE, ...extra };
}

function isEmptyFind(body: unknown): boolean {
  if (!body || typeof body !== "object") return true;
  const alts = (body as { alternatives?: unknown }).alternatives;
  return !Array.isArray(alts) || alts.length === 0;
}

export type PaidFindHandlerDeps = {
  handleFind?: (request: NextRequest) => Promise<Response>;
  paymentStore?: PaymentStore | null;
  verifyPayment?: typeof verifyPayment;
  settlePayment?: typeof settlePayment;
  checkSignature?: typeof checkSignature;
  clockSec?: () => number;
  /**
   * 未指定なら Pro と同じチェーンの読み手。null は読まない。
   * 試験は偽物を渡す。この経路はチェーンへ書かない。
   */
  paymentResolver?: ChainResolver | null;
};

async function defaultPaymentStore(nowMs: number): Promise<PaymentStore | null> {
  if ((await paymentCoreStoreMode(nowMs)) !== "postgres") return null;
  return createPgPaymentStore(getDb()!);
}

function payment402(request: NextRequest, rateHeaders: Record<string, string>, error?: string): NextResponse {
  const rails = paidCheckRails();
  const resourceUrl = `${request.nextUrl.origin}${request.nextUrl.pathname}${request.nextUrl.search}`;
  const headers: Record<string, string> = { ...rateHeaders, ...exposeHeaders({}) };
  if (!rails.base) {
    return NextResponse.json(
      { error: error ?? "paid_find_not_configured", charged: false },
      { status: error ? 402 : 503, headers },
    );
  }
  const body = paidFindX402Body(resourceUrl, rails.base.payTo, error);
  Object.assign(headers, paidFindX402Headers(body));
  const detail = signerStepFor(error);
  const jsonBody = error ? { ...body, charged: false, ...(detail ? { detail } : {}) } : body;
  return NextResponse.json(jsonBody, { status: 402, headers });
}

async function gated402(request: NextRequest, error?: string): Promise<NextResponse> {
  const gate = await publicRateLimit(request, "paid-find-402", 60, 60_000);
  return payment402(request, gate.ok ? gate.headers : {}, error);
}

function tooSlow(charged: false | "unknown"): NextResponse {
  return NextResponse.json(
    { error: "too_slow_retry", charged },
    { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "1" } },
  );
}

async function attachChargedFalse(res: Response, request: Request): Promise<Response> {
  const body = await res.clone().json().catch(() => ({}));
  const merged = { ...(typeof body === "object" && body !== null ? body : {}), charged: false };
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "no-store");
  headers.delete("content-length");
  if (headers.has("Vet402-Signature")) {
    headers.delete("Vet402-Signature");
    return signedJson(request, merged, { status: res.status, headers });
  }
  return NextResponse.json(merged, { status: res.status, headers });
}

function answerHeaders(answer: Response, extra: Record<string, string>): Headers {
  const headers = new Headers(answer.headers);
  headers.delete("content-length");
  for (const [k, v] of Object.entries(exposeHeaders(extra))) headers.set(k, v);
  return headers;
}

const RESPONDERS: BaseCoreResponders = {
  payment402: gated402,
  tooSlow,
  attachChargedFalse,
  answerHeaders,
  exposeHeaders,
  isNoRecordAnswer: isEmptyFind,
};

export async function handlePaidFind(
  request: NextRequest,
  deps: PaidFindHandlerDeps = {},
  opts: { ignorePayment?: boolean; nowMs?: () => number } = {},
): Promise<NextResponse> {
  return withPaidKeyGate(request, "body", (gate) => answerPaidFind(request, deps, opts, gate));
}

async function answerPaidFind(
  request: NextRequest,
  deps: PaidFindHandlerDeps,
  opts: { ignorePayment?: boolean; nowMs?: () => number },
  keyGate: PaidKeyGate,
): Promise<NextResponse> {
  const now = opts.nowMs ?? Date.now;
  const started = now();
  const rails = paidCheckRails();
  if (!rails.base) {
    return NextResponse.json({ error: "paid_find_not_configured" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }

  const paymentSig = request.headers.get("PAYMENT-SIGNATURE");
  if (opts.ignorePayment || !paymentSig) {
    const gate = await publicRateLimit(request, "paid-find-402", 60, 60_000);
    if (!gate.ok) return gate.response as NextResponse;
    return payment402(request, gate.headers);
  }

  const coreMode = deps.paymentStore === undefined ? await paymentCoreStoreMode(Date.now()) : "postgres";
  if (paymentCoreBlocked(coreMode)) {
    return paymentCoreNotReadyResponse(exposeHeaders({}), true, paymentCoreBlockedError(coreMode));
  }
  const store = deps.paymentStore !== undefined ? deps.paymentStore : await defaultPaymentStore(Date.now());
  if (!store) {
    return NextResponse.json(
      { error: "payment_core_not_ready", charged: false },
      { status: 503, headers: exposeHeaders({}) },
    );
  }

  const resourceUrl = `${request.nextUrl.origin}${request.nextUrl.pathname}${request.nextUrl.search}`;
  const amount = PAID_FIND_PRICE_ATOMIC;
  const req = paymentRequirements({ amount, payTo: rails.base.payTo });
  const handleFind = deps.handleFind;
  if (!handleFind) {
    return NextResponse.json({ error: "temporarily_unavailable", charged: false }, { status: 503, headers: exposeHeaders({}) });
  }

  return handleBasePaidCore({
    request,
    paymentSig,
    amount,
    resourceUrl,
    req,
    merge: { discovery: paidFindDiscovery(resourceUrl) },
    started,
    now,
    settleStartBy: SETTLE_START_BY_MS,
    product: "paid_find",
    ledgerRoute: PAID_FIND_ROUTE,
    // 同じ認可を同じ URL に再送すれば、同じ問いの答えを返す。別の q/url は 409 payment_bound_to_another_request で、
    // 「最初の URL に送れば答えが出る」と言い、元の問いは返さない。払い終えた署名はチェーンから誰でも組み直せるので、
    // 元の答えを返すと、財布のアドレスを見た人に、その人が何を探したかが分かる（2026-12-23）。
    // settle 前で止まった行と pending は、Pro と同じく先にチェーンを読んで決める。
    // settled なら facilitator を呼ばない。failed ならその理由の 402（payment_already_used ではない）。
    // まだ使われていなければ、ここで 1 回 settle する（5 分ごとの見回りは読むだけで、settle しない）。
    resolveBeforeResettle: true,
    r: RESPONDERS,
    refuseNewPayment: keyGate.refuseNewPayment,
    deps: {
      store,
      buildAnswer: handleFind,
      verifyPayment: deps.verifyPayment,
      settlePayment: deps.settlePayment,
      checkSignature: deps.checkSignature,
      clockSec: deps.clockSec,
      resolver: deps.paymentResolver === undefined ? createProUsdcChainResolver() : deps.paymentResolver,
    },
  });
}
