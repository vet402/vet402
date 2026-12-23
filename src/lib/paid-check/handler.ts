// ============================================================
// PAID_CHECK_SETTLE_START_BY_MS、PAID_CHECK_PULL_BROADCAST_BY_MS、PAID_CHECK_PULL_SETTLE_BY_MS、PaidCheckHandlerDeps、handlePaidCheck を export する。
// 入口: PAID_CHECK_SETTLE_START_BY_MS、PAID_CHECK_PULL_BROADCAST_BY_MS、PAID_CHECK_PULL_SETTLE_BY_MS、PaidCheckHandlerDeps、handlePaidCheck。
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import { handleCheck } from "@/lib/api/check-handler";
import { isNoVerdictAnswer } from "@/lib/api/no-verdict-answer";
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
import { paidCheckDiscovery } from "./bazaar";
import {
  prepareMppPullPayment,
  settleMppPullPayment,
  verifyMppPushPayment,
  type MppVerifyDeps,
} from "./mpp-verify";
import { parseMppCredentialHeader } from "./mpp-verify";
import { claimMppSignature } from "./ledger";
import { recordOveragePayment } from "./ledger";
import { paidCheckConfigured, paidCheckMppPullEnabled, paidCheckPriceAtomic, paidCheckRails } from "./config";
import { classifyCdpSettle } from "@/lib/payments/core/cdp-port";
import { nextStepFor } from "@/lib/x402/next-step";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { signedJson } from "@/lib/signing/response-signature";
import { getDb } from "@/lib/db/client";
import type { OwnWalletContext } from "@/lib/settlements/own-wallets";
import type { PaymentStore } from "@/lib/payments/core/store";
import type { ChainResolver } from "@/lib/payments/core/resolve";
import { createPgPaymentStore, paymentCoreSchemaReady } from "@/lib/payments/core/store-pg";
import { handleBasePaidCore, type BaseCoreResponders } from "./base-core";

/**
 * Same rule as the RWA paid route: past this point a settle (up to 15 s at the
 * facilitator) could be cut off by the function time limit (maxDuration 60 s),
 * leaving a payment taken and no answer. So nothing is settled or claimed after it.
 */
export const PAID_CHECK_SETTLE_START_BY_MS = 38_000;

/**
 * MPP pull: vet402 broadcasts the payer's signed tx. Past this point the tx is not
 * sent at all, so a slow answer never leaves money moved without a reply.
 */
export const PAID_CHECK_PULL_BROADCAST_BY_MS = 15_000;
/**
 * MPP pull: every send, status and verify read stops here (route maxDuration is
 * 60 s). The claim and the ledger write come after, well inside the limit.
 */
export const PAID_CHECK_PULL_SETTLE_BY_MS = 42_000;

function tooSlow(): NextResponse {
  return NextResponse.json(
    { error: "too_slow_retry", charged: false },
    { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "1" } },
  );
}

const EXPOSE =
  "WWW-Authenticate, PAYMENT-REQUIRED, PAYMENT-RESPONSE, Payment-Receipt, X-Payment-Status, X-Bazaar-Status";

function exposeHeaders(extra: Record<string, string>): Record<string, string> {
  return {
    "Cache-Control": "no-store",
    "Access-Control-Expose-Headers": EXPOSE,
    ...extra,
  };
}

async function payment402(
  request: NextRequest,
  rateHeaders: Record<string, string>,
  error?: string,
): Promise<NextResponse> {
  const rails = paidCheckRails();
  const resourceUrl = `${request.nextUrl.origin}${request.nextUrl.pathname}${request.nextUrl.search}`;
  const amount = paidCheckPriceAtomic();
  const headers: Record<string, string> = { ...rateHeaders, ...exposeHeaders({}) };

  // 使用済みの取引には、払い直さずに済む道を本文で言う。ほかの断りの形は変えない（有料チェックの答えは固定の約束）。
  const reused = error === "signature_reused" ? { detail: nextStepFor(error) } : {};

  if (rails.solana) {
    const modes: ("push" | "pull")[] = paidCheckMppPullEnabled() ? ["push", "pull"] : ["push"];
    headers["WWW-Authenticate"] = (await buildMppSolanaChallenge(rails.solana, amount, Date.now(), modes)).wwwAuthenticate;
  }

  if (rails.base) {
    const body = paidCheckX402Body(resourceUrl, rails.base.payTo, error);
    Object.assign(headers, paidCheckX402Headers(body));
    const jsonBody = error ? { ...body, charged: false, ...reused } : body;
    return NextResponse.json(jsonBody, { status: 402, headers });
  }

  return NextResponse.json(error ? { error, charged: false, ...reused } : { error: "payment_required" }, { status: 402, headers });
}

async function attachChargedFalse(res: Response, request: Request): Promise<Response> {
  const body = await res.clone().json().catch(() => ({}));
  const merged = { ...(typeof body === "object" && body !== null ? body : {}), charged: false };
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "no-store");
  headers.delete("content-length");
  // 2026-12-10: charged:false を足した本文に、足す前の Vet402-Signature を残すと検証が落ちる。
  // 元の答えに署名があったときだけ、足した後の本文で同じ path に署名し直す（鍵が無ければ署名しない）。
  if (headers.has("Vet402-Signature")) {
    headers.delete("Vet402-Signature");
    return signedJson(request, merged, { status: res.status, headers });
  }
  return NextResponse.json(merged, { status: res.status, headers });
}

/** Copy the free route's headers (signature, license, retrieved-at) and add the payment ones. */
function answerHeaders(answer: Response, extra: Record<string, string>): Headers {
  const headers = new Headers(answer.headers);
  headers.delete("content-length");
  for (const [k, v] of Object.entries(exposeHeaders(extra))) headers.set(k, v);
  return headers;
}

/** 判定が無い 200 は無料の check と同じ本文で、課金しない（not_in_catalog と network_unmatched）。 */
function isNoRecordAnswer(body: unknown): boolean {
  return isNoVerdictAnswer(body);
}

export type PaidCheckHandlerDeps = {
  handleCheck?: typeof handleCheck;
  mppVerifyDeps?: (rails: ReturnType<typeof paidCheckRails>) => MppVerifyDeps;
  verifyPayment?: typeof verifyPayment;
  settlePayment?: typeof settlePayment;
  recordOverage?: typeof recordOveragePayment;
  /**
   * D1 B2（2026-12-10）: Base の支払いの芯の表。undefined なら DB に表と payment_key 列があるときだけ Postgres を使う
   * （無ければ main と同じ旧経路）。null なら必ず旧経路。試験はメモリの store を渡す。
   */
  paymentStore?: PaymentStore | null;
  /** チェーンの答え（D1 K5）。route は createPaidCheckChainResolver を渡す。試験が省いたときは null（golden と同じ）。 */
  paymentResolver?: ChainResolver | null;
  ownWalletContext?: OwnWalletContext | null;
  sleep?: (ms: number) => Promise<void>;
  clockSec?: () => number;
  checkSignature?: typeof checkSignature;
};

async function defaultPaymentStore(nowMs: number): Promise<PaymentStore | null> {
  const db = getDb();
  if (!db) return null;
  return (await paymentCoreSchemaReady(db, nowMs)) ? createPgPaymentStore(db) : null;
}

async function gated402(request: NextRequest, error?: string): Promise<NextResponse> {
  const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
  return await payment402(request, gate.ok ? gate.headers : {}, error);
}

const CORE_RESPONDERS: BaseCoreResponders = {
  payment402: gated402,
  tooSlow,
  attachChargedFalse,
  answerHeaders,
  exposeHeaders,
  isNoRecordAnswer,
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
    return await payment402(request, gate.headers);
  }

  const check = deps.handleCheck ?? handleCheck;
  const checkDeps = mcpDeps();
  const resourceUrl = `${request.nextUrl.origin}${request.nextUrl.pathname}${request.nextUrl.search}`;
  const amount = paidCheckPriceAtomic();

  if (hasX402 && rails.base) {
    const req = paymentRequirements({ amount, payTo: rails.base.payTo });
    // 2026-12-08: send this route's own discovery doc so the CDP facilitator lists it in Bazaar.
    const merge = { discovery: paidCheckDiscovery(resourceUrl) };
    const store = deps.paymentStore !== undefined ? deps.paymentStore : await defaultPaymentStore(Date.now());
    if (store) {
      return handleBasePaidCore({
        request,
        paymentSig: paymentSig!,
        amount,
        resourceUrl,
        req,
        merge,
        started,
        now,
        settleStartBy: PAID_CHECK_SETTLE_START_BY_MS,
        r: CORE_RESPONDERS,
        deps: {
          store,
          handleCheck: deps.handleCheck,
          verifyPayment: deps.verifyPayment,
          settlePayment: deps.settlePayment,
          checkSignature: deps.checkSignature,
          resolver: deps.paymentResolver ?? null,
          ownWalletContext: deps.ownWalletContext,
          sleep: deps.sleep,
          clockSec: deps.clockSec,
        },
      });
    }
    // 旧経路（芯の表が DB に無い間・DB が無い試験）: main と同じ。
    let payment: BasePaymentPayload;
    try {
      payment = parsePaymentHeader(paymentSig!, undefined, req);
    } catch (err) {
      if (err instanceof BadPayment) {
        const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
        const rh = gate.ok ? gate.headers : {};
        return await payment402(request, rh, err.reason);
      }
      throw err;
    }

    if (!(await checkSignature(payment))) {
      const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
      const rh = gate.ok ? gate.headers : {};
      return await payment402(request, rh, "signature_does_not_match_from");
    }

    if (!cdpConfigured()) {
      return NextResponse.json({ error: "facilitator_unconfigured", charged: false }, { status: 503, headers: exposeHeaders({}) });
    }

    try {
      const verified = await (deps.verifyPayment ?? verifyPayment)(payment, resourceUrl, fetch, req, merge);
      if (!verified.isValid) {
        const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
        const rh = gate.ok ? gate.headers : {};
        return await payment402(request, rh, verified.invalidReason ?? "payment_invalid");
      }
    } catch (err) {
      logServerErrorSafe("paid_check_verify", err);
      return NextResponse.json({ error: "facilitator_unavailable", charged: false }, { status: 502, headers: exposeHeaders({}) });
    }

    const answer = await check(request, checkDeps);
    if (answer.status !== 200) {
      return attachChargedFalse(answer, request) as Promise<NextResponse>;
    }
    const answerBody = await answer.clone().json();
    if (isNoRecordAnswer(answerBody)) {
      return attachChargedFalse(answer, request) as Promise<NextResponse>;
    }

    if (now() - started > PAID_CHECK_SETTLE_START_BY_MS) return tooSlow();
    const outcome = await (deps.settlePayment ?? settlePayment)(payment, resourceUrl, fetch, req, merge);
    if (outcome.kind === "failed" && classifyCdpSettle(outcome).kind !== "rejected_pre_record") {
      // 放送の後の失敗かもしれない。「課金していない」と言わず、新しい支払い条件も出さない。
      logServerErrorSafe("paid_check_settle_unknown", new Error("success_false_reason_not_pre_broadcast"));
      return NextResponse.json(
        {
          error: "payment_unconfirmed",
          charged: "unknown",
          detail: "This payment may have moved money. Do not pay again. Check your wallet, and if the money left it, send the transaction to support@vet402.com.",
        },
        { status: 202, headers: exposeHeaders({}) },
      );
    }
    if (outcome.kind === "failed") {
      const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
      const rh = gate.ok ? gate.headers : {};
      return await payment402(request, rh, outcome.result.errorReason ?? "settlement_failed");
    }

    if (outcome.kind === "unknown") {
      // Same as the RWA route: answer, but leave a trace to reconcile by hand.
      logServerErrorSafe("paid_check_settle_unknown", new Error(outcome.detail));
    }
    const extra: Record<string, string> = { "X-Payment-Status": outcome.kind === "settled" ? "settled" : "unknown" };
    if (outcome.kind === "settled") {
      extra["PAYMENT-RESPONSE"] = b64json(outcome.result);
      if (outcome.bazaarStatus) extra["X-Bazaar-Status"] = outcome.bazaarStatus;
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

    const parsed = parseMppCredentialHeader(authPayment!);
    if (!("error" in parsed) && parsed.payload.type === "transaction" && paidCheckMppPullEnabled()) {
      return handleMppPull(request, authPayment!, mppDeps, check, checkDeps, started, now, deps.recordOverage ?? recordOveragePayment);
    }

    const verified = await verifyMppPushPayment(authPayment!, mppDeps);
    if ("error" in verified) {
      logServerErrorSafe("paid_check_mpp_rejected", new Error(`push_verify:${verified.error}`));
      const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
      const rh = gate.ok ? gate.headers : {};
      return await payment402(request, rh, verified.error);
    }

    // The signature is claimed only after the answer is ready, as the last step
    // before replying. A request cut off earlier leaves the payment unused, so the
    // same credential can still buy the answer before the challenge expires.
    const answer = await check(request, checkDeps);
    if (answer.status !== 200 || isNoRecordAnswer(await answer.clone().json().catch(() => null))) {
      return attachChargedFalse(answer, request) as Promise<NextResponse>;
    }
    if (now() - started > PAID_CHECK_SETTLE_START_BY_MS) return tooSlow();
    const claimed = await (mppDeps.claimSignature ?? claimMppSignature)(verified.signature);
    if (!claimed) {
      const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
      const rh = gate.ok ? gate.headers : {};
      return await payment402(request, rh, "signature_reused");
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
  return await payment402(request, rh, "payment_rail_mismatch");
}
/**
 * MPP pull mode (2026-11-30). The order keeps the payer's money still until the
 * answer is ready: check the credential, build the answer, broadcast, check the
 * landed tx on chain, then claim the signature and answer. A URL with no record,
 * or an error answer, sends nothing.
 */
async function handleMppPull(
  request: NextRequest,
  authPayment: string,
  mppDeps: MppVerifyDeps,
  check: typeof handleCheck,
  checkDeps: ReturnType<typeof mcpDeps>,
  started: number,
  now: () => number,
  record: typeof recordOveragePayment,
): Promise<NextResponse> {
  const prepared = await prepareMppPullPayment(authPayment, mppDeps);
  if ("error" in prepared) {
    logServerErrorSafe("paid_check_mpp_rejected", new Error(`pull_prepare:${prepared.error}`));
    const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
    return await payment402(request, gate.ok ? gate.headers : {}, prepared.error);
  }

  if (prepared.sponsored) {
    const sponsorGate = await publicRateLimit(request, "paid-check-sponsor", 10, 60_000);
    if (!sponsorGate.ok) {
      logServerErrorSafe("paid_check_mpp_rejected", new Error("pull_prepare:sponsor_rate_limited"));
      return sponsorGate.response as NextResponse;
    }
  }

  const answer = await check(request, checkDeps);
  if (answer.status !== 200 || isNoRecordAnswer(await answer.clone().json().catch(() => null))) {
    return attachChargedFalse(answer, request) as Promise<NextResponse>;
  }
  if (now() - started > PAID_CHECK_PULL_BROADCAST_BY_MS) return tooSlow();

  const settled = await settleMppPullPayment(prepared, { ...mppDeps, nowMs: now }, started + PAID_CHECK_PULL_SETTLE_BY_MS);
  if ("error" in settled) {
    if (settled.retryable) {
      // Nothing was claimed. Sending the same credential again, before the challenge
      // expires, finishes the payment once the tx shows up on chain.
      logServerErrorSafe("paid_check_pull_pending", new Error(settled.error));
      return NextResponse.json(
        { error: "payment_pending", reason: settled.error, signature: prepared.signature, charged: "unknown" },
        { status: 503, headers: exposeHeaders({ "Retry-After": "5" }) },
      );
    }
    logServerErrorSafe("paid_check_mpp_rejected", new Error(`pull_settle:${settled.error}`));
    const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
    return await payment402(request, gate.ok ? gate.headers : {}, settled.error);
  }

  // One checked tx buys one answer: the claim is unique per signature, so of two
  // requests carrying the same tx only the first to get here answers.
  const claimed = await (mppDeps.claimSignature ?? claimMppSignature)(settled.signature);
  if (!claimed) {
    const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
    return await payment402(request, gate.ok ? gate.headers : {}, "signature_reused");
  }

  const receipt = {
    method: "solana",
    intent: "charge",
    transaction: settled.signature,
    payer: settled.payer,
    amount: settled.amount,
    recipient: settled.recipient,
  };
  await record({
    network: settled.network,
    rail: "mpp",
    payer: settled.payer,
    amountAtomic: settled.amount,
    tx: settled.signature,
  });
  return new NextResponse(await answer.text(), {
    status: 200,
    headers: answerHeaders(answer, {
      "X-Payment-Status": "settled",
      "Payment-Receipt": Buffer.from(JSON.stringify(receipt)).toString("base64url"),
    }),
  });
}
