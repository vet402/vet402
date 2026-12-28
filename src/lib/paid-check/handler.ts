// ============================================================
// PAID_CHECK_SETTLE_START_BY_MS、PAID_CHECK_PULL_BROADCAST_BY_MS、PAID_CHECK_PULL_SETTLE_BY_MS、PaidCheckHandlerDeps、handlePaidCheck を export する。
// 入口: PAID_CHECK_SETTLE_START_BY_MS、PAID_CHECK_PULL_BROADCAST_BY_MS、PAID_CHECK_PULL_SETTLE_BY_MS、PaidCheckHandlerDeps、handlePaidCheck。
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import { errorBody } from "@/lib/api/error-body";
import { handleCheck } from "@/lib/api/check-handler";
import { isNoVerdictAnswer } from "@/lib/api/no-verdict-answer";
import { publicRateLimit } from "@/lib/api/public-route";
import { ManualListLookupSession } from "@/lib/decision/manual-list-enforce";
import { manualListKeyIdOf } from "@/lib/keyless-daily/gate";
import { mcpDeps } from "@/lib/mcp/deps";
import type { CheckSellerDeps } from "@/lib/mcp/tools";
import {
  BadPayment,
  MIN_VALIDITY_SECONDS,
  b64json,
  checkSignature,
  parsePaymentHeader,
  paymentRequirements,
  type BasePaymentPayload,
} from "@/lib/x402/base-usdc";
import { cdpConfigured, payerOf, settlePayment, verifyPayment } from "@/lib/x402/cdp-facilitator";
import { facilitatorUnavailableDetail, signatureRefusal, signerStepFor } from "@/lib/x402/next-step";
import { buildMppSolanaChallenge } from "./mpp-challenge";
import { paidCheckX402Body, paidCheckX402Headers } from "./x402-response";
import { paidCheckDiscovery } from "./bazaar";
import {
  prepareMppPullPayment,
  settleMppPullPayment,
  verifyLandedMppPull,
  verifyMppPushPayment,
  type MppVerifyDeps,
  type MppVerifyOk,
} from "./mpp-verify";
import { parseMppCredentialHeader } from "./mpp-verify";
import { claimOrResend, mppCheckRefusal, mppPaidCheckAnswerTarget, mppRefusal, takeMppAnswerSlot } from "./mpp-replay";
import {
  isMppLandedUnanswered,
  keepMppUnusedPrepaidForPayment,
  mppAnswerFailed,
  mppTooSlow,
  refuseLandedUnanswered,
  unusedPrepaidAnswer,
} from "./mpp-unused-prepaid";
import { keepMppUnusedPrepaid, recordOveragePayment } from "./ledger";
import { PAID_CHECK_ROUTE, paidCheckConfigured, paidCheckMppPullEnabled, paidCheckPriceAtomic, paidCheckRails } from "./config";
import { classifyCdpSettle } from "@/lib/payments/core/cdp-port";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { signedJson } from "@/lib/signing/response-signature";
import { getDb } from "@/lib/db/client";
import type { OwnWalletContext } from "@/lib/settlements/own-wallets";
import type { PaymentStore } from "@/lib/payments/core/store";
import type { ChainResolver } from "@/lib/payments/core/resolve";
import { createPgPaymentStore } from "@/lib/payments/core/store-pg";
import { handleBasePaidCore, type BaseCoreResponders } from "./base-core";
import { paidKeyGate, withPaidKeyGate, type PaidKeyGate } from "./key-gate";
import { paymentCoreBlocked, paymentCoreBlockedError, paymentCoreNotReadyResponse, paymentCoreStoreMode } from "./route-store";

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

function tooSlow(charged: false | "unknown"): NextResponse {
  return NextResponse.json(
    { error: "too_slow_retry", charged },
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

  if (rails.solana) {
    const modes: ("push" | "pull")[] = paidCheckMppPullEnabled() ? ["push", "pull"] : ["push"];
    headers["WWW-Authenticate"] = (await buildMppSolanaChallenge(rails.solana, amount, Date.now(), modes)).wwwAuthenticate;
  }

  if (rails.base) {
    const body = paidCheckX402Body(resourceUrl, rails.base.payTo, error);
    Object.assign(headers, paidCheckX402Headers(body));
    // 次の手は本文だけに書く。PAYMENT-REQUIRED の中身（払い方の約束）は変えない。
    const detail = signerStepFor(error);
    const jsonBody = error ? { ...body, charged: false, ...(detail ? { detail } : {}) } : body;
    return NextResponse.json(jsonBody, { status: 402, headers });
  }

  return NextResponse.json(error ? { error, charged: false } : { error: "payment_required" }, { status: 402, headers });
}

/** 着いている MPP の取引に、答えを渡せなかった。この呼び出しでは引いていないが、払い済み。 */
function landedNoAnswer(res: Response, request: Request): Promise<NextResponse> {
  return attachChargedFalse(res, request, { already_paid: true }) as Promise<NextResponse>;
}

async function attachChargedFalse(res: Response, request: Request, extra: { already_paid?: true } = {}): Promise<Response> {
  const body = await res.clone().json().catch(() => ({}));
  const merged = { ...(typeof body === "object" && body !== null ? body : {}), charged: false, ...extra };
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

function isManualListUnavailableError(err: unknown): boolean {
  return err instanceof Error && err.message === "manual_list_unavailable";
}

/** 有料チェック: 名簿か鍵の表が読めなかったときだけ true にする（handleCheck は 503 に潰すので見る）。 */
/** 旧経路（芯の表なし）: 支払い行を読めないので払い済みか言えない。芯の recordUnreadable と同じ本文。 */
function legacyListUnavailableNoStore(): NextResponse {
  return NextResponse.json(
    errorBody({
      error: "temporarily_unavailable",
      charged: "unknown",
      message:
        "The payment record could not be read, so vet402 cannot say whether this payment was used before. This request did not submit it. " +
        "Send the same header again in a few seconds. Do not sign a new payment.",
    }),
    { status: 503, headers: exposeHeaders({ "Retry-After": "2" }) },
  );
}

export class PaidCheckManualListSession extends ManualListLookupSession {
  sawUnavailable = false;

  constructor(loadCallerKeyId?: () => Promise<string | null>) {
    super(
      loadCallerKeyId
        ? async () => {
            try {
              return await loadCallerKeyId();
            } catch (err) {
              if (isManualListUnavailableError(err)) this.sawUnavailable = true;
              throw err;
            }
          }
        : undefined,
    );
  }

  override async ensurePolicies(apiKeyId: string | undefined, wallets: readonly string[]): Promise<void> {
    try {
      await super.ensurePolicies(apiKeyId, wallets);
    } catch (err) {
      if (isManualListUnavailableError(err)) this.sawUnavailable = true;
      throw err;
    }
  }
}

export { runWithResolveApiKeyAttemptOverrideForPaidCheckTest, setResolveApiKeyAttemptOverrideForPaidCheckTest } from "./key-gate";

/** GET /check と同じ口（resolveApiKeyAttempt・ManualListLookupSession）。 */
async function paidCheckCheckDeps(gate: PaidKeyGate, override?: CheckSellerDeps): Promise<CheckSellerDeps> {
  if (override) return override;
  const manualListSession = new PaidCheckManualListSession(async () => {
    const attempt = await gate.attempt();
    if (attempt.kind === "none" || attempt.kind === "rejected") return null;
    return manualListKeyIdOf(attempt);
  });
  return { ...mcpDeps(), manualListSession };
}

export async function paidCheckSellerDeps(request: NextRequest): Promise<CheckSellerDeps> {
  return paidCheckCheckDeps(paidKeyGate(request));
}

export type PaidCheckHandlerDeps = {
  handleCheck?: typeof handleCheck;
  /** 試験で check の deps を差し替える。無いときは paidCheckSellerDeps(request)。 */
  checkSellerDeps?: CheckSellerDeps;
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
  keepUnusedPrepaid?: typeof keepMppUnusedPrepaid;
};

async function defaultPaymentStore(nowMs: number): Promise<PaymentStore | null> {
  if ((await paymentCoreStoreMode(nowMs)) !== "postgres") return null;
  return createPgPaymentStore(getDb()!);
}

async function gated402(request: NextRequest, error?: string): Promise<NextResponse> {
  const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
  return await payment402(request, gate.ok ? gate.headers : {}, error);
}

/** MPP pull の締め切り。放送の前でも、同じ取引を別の要求が放送したかは、ここでは読んでいない。 */
function pullTooSlow(charged: false | "unknown"): NextResponse {
  return NextResponse.json(
    errorBody({
      error: "too_slow_retry",
      charged,
      message: "vet402 ran out of time before it could answer. This request did not send the transaction. Send the same Authorization header again. Do not sign a new payment.",
    }),
    { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "1" } },
  );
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
  return withPaidKeyGate(request, "body", (gate) => answerPaidCheck(request, deps, opts, gate));
}

async function answerPaidCheck(
  request: NextRequest,
  deps: PaidCheckHandlerDeps,
  opts: { ignorePayment?: boolean; nowMs?: () => number },
  keyGate: PaidKeyGate,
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
  const checkDeps: CheckSellerDeps = await paidCheckCheckDeps(keyGate, deps.checkSellerDeps); // mcpDeps() spread in paidCheckCheckDeps
  const listUnavailable = () =>
    (checkDeps.manualListSession as PaidCheckManualListSession | undefined)?.sawUnavailable === true;
  const resourceUrl = `${request.nextUrl.origin}${request.nextUrl.pathname}${request.nextUrl.search}`;
  const amount = paidCheckPriceAtomic();

  if (hasX402 && rails.base) {
    const coreMode = deps.paymentStore === undefined ? await paymentCoreStoreMode(Date.now()) : "postgres";
    if (paymentCoreBlocked(coreMode)) {
      return paymentCoreNotReadyResponse(exposeHeaders({}), true, paymentCoreBlockedError(coreMode));
    }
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
        refuseNewPayment: keyGate.refuseNewPayment,
        deps: {
          store,
          handleCheck: deps.handleCheck,
          sellerDeps: checkDeps,
          manualListUnavailable: listUnavailable,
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
      const pl = payment.payload as { signature?: unknown; authorization: { from: string } };
      return await payment402(request, rh, await signatureRefusal(pl.authorization, pl.signature));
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
      return NextResponse.json(
        { error: "facilitator_unavailable", charged: false, detail: facilitatorUnavailableDetail(MIN_VALIDITY_SECONDS) },
        { status: 502, headers: exposeHeaders({}) },
      );
    }

    const keyRefused = await keyGate.refuseNewPayment();
    if (keyRefused) return keyRefused;

    const answer = await check(request, checkDeps);
    if (answer.status === 503 && listUnavailable()) return legacyListUnavailableNoStore();
    if (answer.status !== 200) {
      return attachChargedFalse(answer, request) as Promise<NextResponse>;
    }
    const answerBody = await answer.clone().json();
    if (isNoRecordAnswer(answerBody)) {
      return attachChargedFalse(answer, request) as Promise<NextResponse>;
    }

    // 旧経路は支払いの行を持たないので、同じ署名の別の要求が送っていないとは言い切れない。
    if (now() - started > PAID_CHECK_SETTLE_START_BY_MS) return tooSlow("unknown");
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
      return handleMppPull(
        request,
        authPayment!,
        mppDeps,
        check,
        checkDeps,
        started,
        now,
        deps.recordOverage ?? recordOveragePayment,
        { keepUnusedPrepaid: deps.keepUnusedPrepaid },
      );
    }

    const verified = await verifyMppPushPayment(authPayment!, mppDeps);
    if ("error" in verified) {
      logServerErrorSafe("paid_check_mpp_rejected", new Error(`push_verify:${verified.error}`));
      if (isMppLandedUnanswered(verified)) {
        return refuseLandedUnanswered(verified, PAID_CHECK_ROUTE, mppDeps, { keepUnusedPrepaid: deps.keepUnusedPrepaid }, exposeHeaders({}));
      }
      const refused = mppCheckRefusal(verified.error, exposeHeaders({}));
      if (refused) return refused;
      const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
      const rh = gate.ok ? gate.headers : {};
      return await payment402(request, rh, verified.error);
    }

    const prepaidWrite = { keepUnusedPrepaid: deps.keepUnusedPrepaid };
    return answerPaidMpp(request, {
      verified,
      resourceUrl: mppPaidCheckAnswerTarget(request),
      mppDeps,
      check: () => check(request, checkDeps),
      tooLate: () => now() - started > PAID_CHECK_SETTLE_START_BY_MS,
      pay: async () => verified,
      record: deps.recordOverage ?? recordOveragePayment,
      keepUnusedOnFailure: true,
      prepaidWrite,
    });
  }

  const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
  const rh = gate.ok ? gate.headers : {};
  return await payment402(request, rh, "payment_rail_mismatch");
}
/**
 * Build the answer, take the payment, claim the signature, answer. The claim is the last
 * step before replying, so a request cut off earlier leaves the payment unused and the same
 * credential still buys the answer. A tx that was used before returns the answer again
 * within the limits of mpp-replay.ts, and the ledger keeps one row.
 */
async function answerPaidMpp(
  request: NextRequest,
  p: {
    verified?: MppVerifyOk;
    signature?: string;
    resourceUrl: string;
    mppDeps: MppVerifyDeps;
    check: () => Promise<Response>;
    tooLate: () => boolean;
    /** push: the checked tx. pull: broadcast it now, or answer why it is not paid. */
    pay: () => Promise<MppVerifyOk | NextResponse>;
    record: typeof recordOveragePayment;
    /** 先に着地した push だけ。pull はまだ送っていないので行を残さない。 */
    keepUnusedOnFailure?: boolean;
    prepaidWrite?: { keepUnusedPrepaid?: typeof keepMppUnusedPrepaid };
    /** pull: 前に放送した取引が着いているのを確かめた。この呼び出しで引かなくても、払い済みだと言う。 */
    landed?: boolean;
  },
): Promise<NextResponse> {
  const prepaidTx = p.verified;
  const signature = p.signature ?? prepaidTx?.signature;
  if (!signature) throw new Error("mpp_answer_missing_signature");
  const headers = exposeHeaders({});
  const slot = await takeMppAnswerSlot(request, signature, p.resourceUrl, headers);
  if (!slot.ok) return slot.refusal;
  let answered = false;
  try {
    let answer: Response;
    try {
      answer = await p.check();
    } catch (err) {
      logServerErrorSafe("paid_check_mpp_answer", err);
      if (prepaidTx && p.keepUnusedOnFailure) {
        const kept = await keepMppUnusedPrepaidForPayment(prepaidTx, PAID_CHECK_ROUTE, "error", p.mppDeps, p.prepaidWrite);
        return unusedPrepaidAnswer(
          mppAnswerFailed(headers),
          prepaidTx,
          kept,
          headers,
        );
      }
      return mppRefusal("temporarily_unavailable", headers);
    }
    const noVerdict = answer.status === 200 && isNoRecordAnswer(await answer.clone().json().catch(() => null));
    if (answer.status !== 200 || noVerdict) {
      if (prepaidTx && p.keepUnusedOnFailure) {
        const kept = await keepMppUnusedPrepaidForPayment(
          prepaidTx,
          PAID_CHECK_ROUTE,
          noVerdict ? "no_verdict" : `http_${answer.status}`,
          p.mppDeps,
          p.prepaidWrite,
        );
        return unusedPrepaidAnswer(answer, prepaidTx, kept, headers);
      }
      return p.landed ? landedNoAnswer(answer, request) : ((await attachChargedFalse(answer, request)) as NextResponse);
    }
    if (p.tooLate()) {
      if (prepaidTx && p.keepUnusedOnFailure) {
        const kept = await keepMppUnusedPrepaidForPayment(prepaidTx, PAID_CHECK_ROUTE, "too_slow", p.mppDeps, p.prepaidWrite);
        return unusedPrepaidAnswer(mppTooSlow(headers), prepaidTx, kept, headers);
      }
      return p.landed ? landedNoAnswer(pullTooSlow(false), request) : pullTooSlow("unknown");
    }
    let answerBody: string;
    try {
      answerBody = await answer.text();
    } catch (err) {
      logServerErrorSafe("paid_check_mpp_answer_body", err);
      if (prepaidTx && p.keepUnusedOnFailure) {
        const kept = await keepMppUnusedPrepaidForPayment(prepaidTx, PAID_CHECK_ROUTE, "error", p.mppDeps, p.prepaidWrite);
        return unusedPrepaidAnswer(
          mppAnswerFailed(headers),
          prepaidTx,
          kept,
          headers,
        );
      }
      return mppRefusal("temporarily_unavailable", headers);
    }
    const paid = await p.pay();
    if (paid instanceof NextResponse) return paid;
    const claim = await claimOrResend(signature, p.mppDeps);
    if (claim === "unused_prepaid") return mppRefusal("signature_reused", headers);
    if (claim === "unreadable") return mppRefusal("temporarily_unavailable", headers);

    const receipt = {
      method: "solana",
      intent: "charge",
      transaction: paid.signature,
      payer: paid.payer,
      amount: paid.amount,
      recipient: paid.recipient,
    };
    if (claim === "settled" || claim === "resent") {
      await p.record({ network: paid.network, rail: "mpp", payer: paid.payer, amountAtomic: paid.amount, tx: paid.signature });
    }
    const res = new NextResponse(answerBody, {
      status: 200,
      headers: answerHeaders(answer, {
        "X-Payment-Status": claim === "settled" ? "settled" : "already_settled",
        "Payment-Receipt": Buffer.from(JSON.stringify(receipt)).toString("base64url"),
      }),
    });
    answered = true;
    return res;
  } finally {
    if (!answered) await slot.giveBack();
  }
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
  checkDeps: CheckSellerDeps,
  started: number,
  now: () => number,
  record: typeof recordOveragePayment,
  prepaidWrite: { keepUnusedPrepaid?: typeof keepMppUnusedPrepaid },
): Promise<NextResponse> {
  const prepared = await prepareMppPullPayment(authPayment, mppDeps);
  if ("error" in prepared) {
    logServerErrorSafe("paid_check_mpp_rejected", new Error(`pull_prepare:${prepared.error}`));
    const refused = mppCheckRefusal(prepared.error, exposeHeaders({}));
    if (refused) return refused;
    const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
    return await payment402(request, gate.ok ? gate.headers : {}, prepared.error);
  }

  const answerWith = (pay: () => Promise<MppVerifyOk | NextResponse>, tooLateMs: number, landed = false) =>
    answerPaidMpp(request, {
      signature: prepared.signature,
      resourceUrl: mppPaidCheckAnswerTarget(request),
      mppDeps,
      check: () => check(request, checkDeps),
      tooLate: () => now() - started > tooLateMs,
      pay,
      record,
      landed,
    });

  if (prepared.landedOnly) {
    // Used before, or sent after the challenge expired: read the landed tx, never broadcast.
    const verified = await verifyLandedMppPull(prepared, { ...mppDeps, nowMs: mppDeps.nowMs ?? now });
    if ("error" in verified) {
      logServerErrorSafe("paid_check_mpp_rejected", new Error(`pull_landed:${verified.error}`));
      if (isMppLandedUnanswered(verified)) {
        return refuseLandedUnanswered(verified, PAID_CHECK_ROUTE, mppDeps, prepaidWrite, exposeHeaders({}));
      }
      const refused = mppCheckRefusal(verified.error, exposeHeaders({}), prepared.signature);
      if (refused) return refused;
      const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
      return await payment402(request, gate.ok ? gate.headers : {}, verified.error);
    }
    return answerWith(async () => verified, PAID_CHECK_SETTLE_START_BY_MS, true);
  }

  if (prepared.sponsored) {
    const sponsorGate = await publicRateLimit(request, "paid-check-sponsor", 10, 60_000);
    if (!sponsorGate.ok) {
      logServerErrorSafe("paid_check_mpp_rejected", new Error("pull_prepare:sponsor_rate_limited"));
      return sponsorGate.response as NextResponse;
    }
  }

  return answerWith(async () => {
    const settled = await settleMppPullPayment(prepared, { ...mppDeps, nowMs: now }, started + PAID_CHECK_PULL_SETTLE_BY_MS);
    if (!("error" in settled)) return settled;
    if (settled.retryable) {
      // Nothing was claimed. Sending the same credential again finishes the payment
      // once the tx shows up on chain.
      logServerErrorSafe("paid_check_pull_pending", new Error(settled.error));
      return mppRefusal("payment_pending", exposeHeaders({}), { reason: settled.error, signature: prepared.signature });
    }
    logServerErrorSafe("paid_check_mpp_rejected", new Error(`pull_settle:${settled.error}`));
    const landed = settled.landed && { ...settled.landed, error: settled.error };
    if (landed && isMppLandedUnanswered(landed)) {
      return refuseLandedUnanswered(landed, PAID_CHECK_ROUTE, mppDeps, prepaidWrite, exposeHeaders({}));
    }
    const refused = mppCheckRefusal(settled.error, exposeHeaders({}), prepared.signature);
    if (refused) return refused;
    const gate = await publicRateLimit(request, "paid-check-402", 60, 60_000);
    return await payment402(request, gate.ok ? gate.headers : {}, settled.error);
  }, PAID_CHECK_PULL_BROADCAST_BY_MS);
}
