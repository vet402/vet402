// ============================================================
// OVERAGE_SETTLE_START_BY_MS、OveragePaymentDeps、handleKeylessDailyOveragePayment を export する。
// 入口: OVERAGE_SETTLE_START_BY_MS、OveragePaymentDeps、handleKeylessDailyOveragePayment。
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { paymentRequirements } from "@/lib/x402/base-usdc";
import type { settlePayment, verifyPayment } from "@/lib/x402/cdp-facilitator";
import { nextStepFor, signatureRefusal } from "@/lib/x402/next-step";
import { handleBasePaidCore, type BaseCoreResponders } from "@/lib/paid-check/base-core";
import { createPaidCheckChainResolver } from "@/lib/paid-check/chain-resolver";
import {
  paymentCoreBlocked,
  paymentCoreBlockedError,
  paymentCoreNotReadyResponse,
  paymentCoreStoreMode,
  routeChainResolver,
  routePaymentStore,
} from "@/lib/paid-check/route-store";
import type { ChainResolver } from "@/lib/payments/core/resolve";
import type { PaymentStore } from "@/lib/payments/core/store";
import { buildMppSolanaChallenge } from "@/lib/paid-check/mpp-challenge";
import { paidCheckRails } from "@/lib/paid-check/config";
import { verifyMppPushPayment, type MppVerifyDeps } from "@/lib/paid-check/mpp-verify";
import { claimOrResend, mppCheckRefusal, mppRefusal, takeMppAnswerSlot } from "@/lib/paid-check/mpp-replay";
import { recordOveragePayment } from "@/lib/paid-check/ledger";
import {
  isMppLandedLate,
  keepMppUnusedPrepaidForPayment,
  landedLatePrepaidAnswer,
  unusedPrepaidAnswer,
  type MppUnusedPrepaidWriteDeps,
} from "@/lib/paid-check/mpp-unused-prepaid";
import type { MppVerifyOk } from "@/lib/paid-check/mpp-verify";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { isNoVerdictAnswer } from "@/lib/api/no-verdict-answer";
import type { ClientUsageRoute } from "@/lib/api/client-usage";
import { keylessDailyLimitFields } from "./limit-body";
import { recordPaidSameDayIfLimited } from "./limit-ref";
import { dailyLimitUsageRoute, overageAcceptsMpp, overageLimitSurface } from "./limit-route";
import { overagePriceAtomic } from "./config";
import { overageExposeHeaders, overageResource, overageX402Body, overageX402Headers } from "./x402-response";

async function payment402(
  request: NextRequest,
  rateHeaders: Record<string, string>,
  error: string | undefined,
  ledgerRoute: string,
): Promise<NextResponse> {
  const rails = paidCheckRails();
  const resourceUrl = `${request.nextUrl.origin}${request.nextUrl.pathname}`;
  const amount = overagePriceAtomic();
  // 監査4 低#1: 払い方を載せる 402 のときだけ「この応答の払い方で払える」と言う。
  const payable = rails.base !== null || (overageAcceptsMpp(ledgerRoute) && rails.solana !== null);
  const limitFields = keylessDailyLimitFields(payable, undefined, overageLimitSurface(ledgerRoute));
  const headers: Record<string, string> = { ...rateHeaders, ...overageExposeHeaders() };
  // 次の手は本文だけに書く。PAYMENT-REQUIRED の中身（払い方の約束）は変えない。
  const step = nextStepFor(error);
  const detail = step ? { detail: step } : {};

  if (overageAcceptsMpp(ledgerRoute) && rails.solana) {
    headers["WWW-Authenticate"] = (await buildMppSolanaChallenge(rails.solana, amount)).wwwAuthenticate;
  }

  if (rails.base) {
    const body = { ...overageX402Body(resourceUrl, rails.base.payTo), ...limitFields, ...(error ? { error } : {}) };
    Object.assign(headers, overageX402Headers(body));
    return NextResponse.json({ ...body, charged: false, ...detail }, { status: 402, headers });
  }

  return NextResponse.json({ ...limitFields, ...(error ? { error, charged: false } : { charged: false }) }, {
    status: 402,
    headers,
  });
}

/**
 * 行に結び付ける URL。問いの中身（調べる URL など）は行に残さず、hash だけにする。
 * 同じ署名を別の問いに送ると 409 で、中身は出ない。
 */
function bindingUrlOf(request: NextRequest, resourceUrl: string): string {
  const query = createHash("sha256").update(request.nextUrl.search).digest("hex");
  return `${resourceUrl}?q=sha256:${query}`;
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

/** 受ける署名の残り時間の下限: verify 15 秒 + settle 15 秒 + facilitator が要る 6 秒（Pro と同じ値）。 */
export const OVERAGE_MIN_VALIDITY_SEC = 36;
/** 同じ署名の別の要求を待つ上限と、チェーンを読む上限。どちらも maxDuration 30 秒の内に答えるための値。 */
const OVERAGE_WAIT_FOR_HOLDER_MS = 10_000;
const OVERAGE_CHAIN_BUDGET_MS = 8_000;
const OVERAGE_CHAIN_READ_START_BY_MS = 20_000;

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
  /** 支払いの行の置き場。無いときは DB の芯の表（route-store.ts）。 */
  paymentStore?: PaymentStore;
  paymentResolver?: ChainResolver | null;
  sleep?: (ms: number) => Promise<void>;
  /** x402 の支払いは芯が台帳に書く。ここは MPP の記帳だけ。 */
  recordOverage?: typeof recordOveragePayment;
  mppVerifyDeps?: (rails: ReturnType<typeof paidCheckRails>) => MppVerifyDeps;
} & MppUnusedPrepaidWriteDeps;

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

  const coreMode = deps.paymentStore === undefined ? await paymentCoreStoreMode(now()) : "postgres";
  if (hasX402 && paymentCoreBlocked(coreMode)) {
    return paymentCoreNotReadyResponse(overageExposeHeaders(), true, paymentCoreBlockedError(coreMode));
  }

  if (hasX402 && rails.base) {
    const responders: BaseCoreResponders = {
      payment402: (req, error) => payment402(req, rateHeaders, error, ledgerRoute),
      tooSlow,
      attachChargedFalse,
      answerHeaders,
      exposeHeaders: overageExposeHeaders,
      isNoRecordAnswer: isNoVerdictAnswer,
    };
    // 2026-12-23（監査 高2）: 有料チェックと同じ支払いの芯に載せる。払った後の同じ署名は、期限の後でも同じ問いの答えを返す。
    return handleBasePaidCore({
      request,
      paymentSig: paymentSig!,
      amount,
      resourceUrl,
      bindingUrl: bindingUrlOf(request, resourceUrl),
      req: paymentRequirements({ amount, payTo: rails.base.payTo }),
      merge: { bazaar: false },
      // CDP receives the route alone, not the resource the payer echoed (it may carry the caller's
      // query from an older 402). The resource is not part of the EIP-3009 signature; accepted and
      // payload stay as sent. verify and settle get the same object.
      facilitatorPayment: (payment) => ({ ...payment, resource: overageResource(resourceUrl) }),
      started,
      now,
      settleStartBy: OVERAGE_SETTLE_START_BY_MS,
      minValiditySec: OVERAGE_MIN_VALIDITY_SEC,
      waitForHolderMs: OVERAGE_WAIT_FOR_HOLDER_MS,
      withholdOnFailedSettle: true,
      chainReadStartBy: OVERAGE_CHAIN_READ_START_BY_MS,
      mismatchReason: (payment) => {
        const pl = payment.payload as { signature?: unknown; authorization: { from: string } };
        return signatureRefusal(pl.authorization, pl.signature);
      },
      ledgerRoute,
      // 2026-12-13: settle の後に、同じ日に上限に当たっていた呼び手なら数える。応答の後に走り、応答・額・ヘッダは変えない。
      onSettled: () => recordPaidSameDayIfLimited(request, paidSameDayRoute(ledgerRoute)),
      r: responders,
      deps: {
        store: deps.paymentStore ?? (await routePaymentStore()),
        buildAnswer: async () => answer(),
        verifyPayment: deps.verifyPayment,
        settlePayment: deps.settlePayment,
        resolver: deps.paymentResolver !== undefined
          ? deps.paymentResolver
          : routeChainResolver(() => createPaidCheckChainResolver(undefined, OVERAGE_CHAIN_BUDGET_MS)),
        sleep: deps.sleep,
      },
    });
  }

  // 2026-12-14: /check の 402 は MPP を出さないので、MPP の支払いも受けない（payment_rail_mismatch の 402）。
  if (hasMpp && rails.solana && overageAcceptsMpp(ledgerRoute)) {
    const mppDeps =
      deps.mppVerifyDeps?.(rails) ??
      ({
        secretKey: rails.solana.secretKey,
        expectedAmount: amount,
        expectedRecipient: rails.solana.recipient,
      } satisfies MppVerifyDeps);

    const verified = await verifyMppPushPayment(authPayment!, mppDeps);
    if ("error" in verified) {
      if (isMppLandedLate(verified)) {
        const kept = await keepMppUnusedPrepaidForPayment(verified, ledgerRoute, "payment_landed_late", mppDeps, deps);
        return landedLatePrepaidAnswer(verified, kept, overageExposeHeaders());
      }
      return mppCheckRefusal(verified.error, overageExposeHeaders()) ?? (await payment402(request, rateHeaders, verified.error, ledgerRoute));
    }
    const slot = await takeMppAnswerSlot(request, verified.signature, bindingUrlOf(request, resourceUrl), overageExposeHeaders());
    if (!slot.ok) return slot.refusal;

    let answered = false;
    try {
      let res: Response;
      try {
        res = await answer();
      } catch (err) {
        // 監査5 L2: 行を残し、呼び手には tx と返金の案内を含む 5xx の JSON を返す（例外をそのまま route へ投げない）。
        logServerErrorSafe("keyless_daily_mpp_answer", err);
        const kept = await keepMppUnusedPrepaidForPayment(verified, ledgerRoute, "error", mppDeps, deps);
        return unusedPrepaidAnswer(
          NextResponse.json({ error: "temporarily_unavailable" }, { status: 503, headers: { ...overageExposeHeaders(), "Retry-After": "1" } }),
          verified,
          kept,
          overageExposeHeaders(),
        );
      }
      const noVerdict = res.status === 200 && (await isNoRecordAnswer(res));
      if (res.status !== 200 || noVerdict) {
        const kept = await keepMppUnusedPrepaidForPayment(verified, ledgerRoute, noVerdict ? "no_verdict" : `http_${res.status}`, mppDeps, deps);
        return unusedPrepaidAnswer(res, verified, kept, overageExposeHeaders());
      }
      // The signature is used up only now, with the answer ready (same as the paid check).
      if (now() - started > OVERAGE_SETTLE_START_BY_MS) {
        const kept = await keepMppUnusedPrepaidForPayment(verified, ledgerRoute, "too_slow", mppDeps, deps);
        return unusedPrepaidAnswer(tooSlow(), verified, kept, overageExposeHeaders());
      }
      let body: string;
      try {
        body = await res.text();
      } catch (err) {
        logServerErrorSafe("keyless_daily_mpp_answer_body", err);
        const kept = await keepMppUnusedPrepaidForPayment(verified, ledgerRoute, "error", mppDeps, deps);
        return unusedPrepaidAnswer(
          NextResponse.json({ error: "temporarily_unavailable" }, { status: 503, headers: { ...overageExposeHeaders(), "Retry-After": "1" } }),
          verified,
          kept,
          overageExposeHeaders(),
        );
      }
      const claim = await claimOrResend(verified.signature, mppDeps);
      if (claim === "unused_prepaid" || claim === "unreadable") {
        return mppRefusal(claim === "unreadable" ? "temporarily_unavailable" : "signature_reused", overageExposeHeaders());
      }

      const receipt = {
        method: "solana",
        intent: "charge",
        transaction: verified.signature,
        payer: verified.payer,
        amount: verified.amount,
        recipient: verified.recipient,
      };
      if (claim === "settled" || claim === "resent") {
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
        if (claim === "settled") {
          // 2026-12-13: 署名を使い切った（settle と同じ）後に数える。応答の後に走り、応答は変えない。
          recordPaidSameDayIfLimited(request, paidSameDayRoute(ledgerRoute));
        }
      }
      answered = true;
      return new NextResponse(body, {
        status: 200,
        headers: answerHeaders(res, {
          "X-Payment-Status": claim === "settled" ? "settled" : "already_settled",
          "Payment-Receipt": Buffer.from(JSON.stringify(receipt)).toString("base64url"),
        }),
      });
    } finally {
      if (!answered) await slot.giveBack();
    }
  }

  return await payment402(request, rateHeaders, "payment_rail_mismatch", ledgerRoute);
}