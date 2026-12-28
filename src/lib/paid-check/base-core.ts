// ============================================================
// PAID_CHECK_HARD_END_MS、BaseCoreResponders、BaseCoreDeps、handleBasePaidCore を export する。
// 入口: PAID_CHECK_HARD_END_MS、BaseCoreResponders、BaseCoreDeps、handleBasePaidCore。
// ============================================================
import { createHash, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getAddress } from "viem";
import { errorBody } from "@/lib/api/error-body";
import { handleCheck } from "@/lib/api/check-handler";
import { consumeIpRateLimit, getClientIp, refundIpRateLimit } from "@/lib/api/ip-rate-limit";
import { publicRateLimit } from "@/lib/api/public-route";
import { ipCounterKey } from "@/lib/decision/lookup-caller";
import { mcpDeps } from "@/lib/mcp/deps";
import {
  BadPayment,
  MIN_VALIDITY_SECONDS,
  b64json,
  checkSignature as realCheckSignature,
  parsePaymentHeader,
  parsePaymentShape,
  X402_NETWORK,
  type BasePaymentPayload,
  type BaseUsdcPaymentRequirements,
} from "@/lib/x402/base-usdc";
import {
  cdpConfigured,
  payerOf,
  settlePayment,
  verifyPayment,
  type MergeOptions,
  type SettleOutcome,
  type SettleResult,
  type VerifyResult,
} from "@/lib/x402/cdp-facilitator";
import { facilitatorUnavailableDetail, mayHideUsedNonce, nonceWasUsed, signatureRefusal } from "@/lib/x402/next-step";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import type { CheckSellerDeps } from "@/lib/mcp/tools";
import type { OwnWalletContext } from "@/lib/settlements/own-wallets";
import { authHash, authorizationKey, type AuthorizationKey, type Eip3009Authorization } from "@/lib/payments/core/identity";
import type { LedgerEntry, NewAuthorization, PaymentProduct, PaymentRow, PaymentStore } from "@/lib/payments/core/store";
import { classifyCdpSettle, logSafeReason, type CdpSettleSignal } from "@/lib/payments/core/cdp-port";
import { applyResolution, type ChainResolver } from "@/lib/payments/core/resolve";
import { PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC } from "@/lib/billing/pro-usdc-plan";
import { isOwnOveragePayer } from "./ledger";
import { PAID_CHECK_ROUTE } from "./config";

/** settle 前の 402 本文に charged が無ければ false を足す（PAYMENT-REQUIRED の中身は触らない）。読むのは、この関数の直前に自分で組んだ答えだけ。 */
async function refuseBeforeSettle(p: Promise<NextResponse>): Promise<NextResponse> {
  const res = await p;
  if (res.status !== 402) return res;
  const parsed = (await res.clone().json().catch(() => null)) as Record<string, unknown> | null;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.hasOwn(parsed, "charged")) return res;
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  return NextResponse.json({ ...parsed, charged: false }, { status: 402, headers });
}

/**
 * D1 B2・B3（2026-12-10）: Base の有料チェック（x402・CDP）を支払いの芯（payment_authorizations）に載せた流れ。
 * handler.ts の hasX402 && rails.base の枝から、芯の表が使えるときだけ呼ばれる（使えなければ main と同じ旧経路）。
 *
 * 流れ: 解読 → 署名 → 行を読む（あれば continueRow）→ verify → 答えを作る → 課金できるか → 締め切り → received を挿入
 *       → claim（リース）→ markSending → settle → 1 文で finish。
 *
 * 答えは main と同じ（tests/paid-check-golden.test.ts の 14 場面）。変えたのは次の 4 つだけ（設計書 §3.1 の表）:
 *   - settled の行への同じヘッダの再送 → 200 の答え＋X-Payment-Status: already_settled＋保存した PAYMENT-RESPONSE（D2）
 *   - pending の行への再送 → 解決役が settled / failed と言うまで、初回と同じ 200 の答え＋X-Payment-Status: unknown。もう一度 settle しない（D1・D6）
 *   - released の行への再送 → 402 の前に同じ解決役を読む。着金していれば答えを返す。着金が無ければ 402 payment_released
 *   - 同じヘッダの同時 2 本 → 2 本目はリースを待ち、1 本目の結果で答える。settle は 1 回（D6）
 *   - settle の success:false で、理由が放送前の語（cdp-port.ts の許可リスト）でない → 402 ではなく 200 の答え＋unknown（D5）
 *   - 別の URL に同じヘッダ・同じ nonce の別の認可 → 409。行に触れない（A7・A10）
 * 2026-12-23（監査 高2）: 鍵なしの超過分と有料の RWA の 2 本もここを通る。違いは Ctx の任意の欄だけで渡す
 * （bindingUrl・minValiditySec・waitForHolderMs・withholdOnFailedSettle・scheme）。欄を渡さない有料チェックの答えは変わらない。
 * paid_find は resolveBeforeResettle を立てる。別の q/url に送られた署名は、ほかの入口と同じ 409（元の問いは言わない）。
 *
 * 再送で答えを渡す範囲（2026-12-23 独立点検 中2・全部の入口で同じ）: 払い終えた署名はチェーンの calldata で誰でも組み直せるので、
 * 答えは「払われた 1 回分」を取り損ねた人のための物に限る。期限（validBefore）から RESEND_WINDOW_SEC まで、呼び手ごとに
 * RESEND_LIMIT 回。答えを保存しないのは、調べた URL の判定を財布のアドレスと並べて残す物を増やさないため。
 * 回数を支払いごとでなく呼び手ごとに数えるのは、他人が使い切って払った人を締め出せないようにするため。
 */

/** 設計書 §2.6: 開始から 57 s で全部を終える（route の maxDuration 60 s）。待つのは min(25 s, HARD_END − 5 s) まで。 */
export const PAID_CHECK_HARD_END_MS = 57_000;
const WAIT_FOR_HOLDER_MS = 25_000;
const POLL_MS = 500;

export type BaseCoreResponders = {
  /** failed: 放送の前に断られた settle の返事。PAYMENT-RESPONSE に載せる入口だけが使う。 */
  payment402(request: NextRequest, error?: string, failed?: SettleResult): Promise<NextResponse>;
  /** false: この認可の行が無い（まだ誰も送っていない）。"unknown": 行がある・読めない（同じ署名の別の要求が送ったかもしれない）。 */
  tooSlow(charged: false | "unknown"): NextResponse;
  attachChargedFalse(res: Response, request: Request): Promise<Response>;
  answerHeaders(answer: Response, extra: Record<string, string>): Headers;
  exposeHeaders(extra: Record<string, string>): Record<string, string>;
  isNoRecordAnswer(body: unknown): boolean;
};

export type BaseCoreDeps = {
  store: PaymentStore;
  handleCheck?: typeof handleCheck;
  /** 有料チェックだけ。無いときは handleCheck に mcpDeps()（find・RWA は今までどおり）。 */
  sellerDeps?: CheckSellerDeps;
  /** 有料チェック: PaidCheckManualListSession が名簿か鍵の表を読めなかったとき true。 */
  manualListUnavailable?: () => boolean;
  verifyPayment?: typeof verifyPayment;
  settlePayment?: typeof settlePayment;
  checkSignature?: typeof realCheckSignature;
  /** 答えを作る関数。無いときは handleCheck（有料チェック）。 */
  buildAnswer?: (request: NextRequest) => Promise<Response>;
  /** チェーンの答え（K5）。paid_check の route は Pro と同じ USDC の署名窓を渡す。無いときは main と同じ（unknown / 402）。 */
  resolver?: ChainResolver | null;
  ownWalletContext?: OwnWalletContext | null;
  sleep?: (ms: number) => Promise<void>;
  /** 解読の時計（秒）。既定は Date.now。 */
  clockSec?: () => number;
};

/**
 * 署名の方式と facilitator の差し替え（2026-12-23）。無いときは Base の USDC（EIP-3009・CDP）。
 * parse と parseShape は BadPayment（@/lib/x402/base-usdc）を投げる。parseShape は時計を見ない。
 */
export type PaymentScheme<P> = {
  network: string;
  facilitator: PaymentRow["facilitator"];
  parse(header: string, nowSec: number | undefined): P;
  parseShape(header: string): P;
  /** 行の鍵になる値と、署名された値すべての hash。 */
  signed(payment: P): { auth: Eip3009Authorization; hash: string };
  check(payment: P): Promise<boolean>;
  /** 署名が合わない時の理由の語。 */
  mismatchReason(payment: P): Promise<string>;
  configured(): boolean;
  verify(payment: P): Promise<VerifyResult>;
  settle(payment: P): Promise<SettleOutcome>;
  classify(outcome: SettleOutcome): CdpSettleSignal;
};

/** Base の USDC。deps の差し替え（試験）と c.req・c.merge はここで閉じ込める。 */
function baseScheme(c: Ctx): PaymentScheme<BasePaymentPayload> {
  const { deps } = c;
  const send = c.facilitatorPayment ?? ((p: BasePaymentPayload) => p);
  return {
    network: X402_NETWORK,
    facilitator: "cdp",
    parse: (header, nowSec) => parsePaymentHeader(header, nowSec, c.req, c.minValiditySec),
    parseShape: (header) => parsePaymentShape(header, c.req),
    signed(p) {
      const auth = (p.payload as { authorization: Eip3009Authorization }).authorization;
      return { auth, hash: authHash(auth) };
    },
    check: (p) => (deps.checkSignature ?? realCheckSignature)(p),
    mismatchReason:
      c.mismatchReason ??
      (async (p) => {
        const pl = p.payload as { signature?: unknown; authorization: Eip3009Authorization };
        return signatureRefusal(pl.authorization, pl.signature);
      }),
    configured: cdpConfigured,
    verify: (p) => (deps.verifyPayment ?? verifyPayment)(send(p), c.resourceUrl, fetch, c.req, c.merge),
    settle: (p) => (deps.settlePayment ?? settlePayment)(send(p), c.resourceUrl, fetch, c.req, c.merge),
    classify: classifyCdpSettle,
  };
}

type Ctx = {
  request: NextRequest;
  paymentSig: string;
  amount: string;
  resourceUrl: string;
  req: BaseUsdcPaymentRequirements;
  merge: MergeOptions;
  started: number;
  now: () => number;
  settleStartBy: number;
  deps: BaseCoreDeps;
  r: BaseCoreResponders;
  /** 既定は paid_check。有料 find は paid_find。 */
  product?: PaymentProduct;
  /** 台帳の route。既定は paid:check。 */
  ledgerRoute?: string;
  /**
   * paid_find。received と、settle を送る前に止まった settling は、先にチェーンを読む。
   * pending はどちらの経路でも読む（resolver が null なら読まない）。
   */
  resolveBeforeResettle?: boolean;
  /** 行に結び付ける URL。facilitator に送る resourceUrl と違う時だけ渡す（問いの中身を facilitator に送らない入口）。 */
  bindingUrl?: string;
  /** 受ける署名の残り時間の下限（秒）。既定は 60。 */
  minValiditySec?: number;
  /** 同じ署名の別の要求を待つ上限。既定は 25 秒。maxDuration の短い route は短くする。 */
  waitForHolderMs?: number;
  /**
   * settle が「失敗」と答え、放送の前とは言い切れない時に、中身を渡さずチェーンを読む。
   * 着金していれば渡し、まだ決まらなければ 202 で同じ署名の再送を頼む。無いときは答えを渡して unknown と言う（有料チェック）。
   */
  withholdOnFailedSettle?: boolean;
  /** settle の後にチェーンを読み始めてよい、開始からの時間。過ぎていれば読まずに 202。 */
  chainReadStartBy?: number;
  /** facilitator に送る直前に、署名の外の欄（resource）を差し替える。 */
  facilitatorPayment?: (payment: BasePaymentPayload) => BasePaymentPayload;
  mismatchReason?: (payment: BasePaymentPayload) => Promise<string>;
  /** 新しく settle してはいけない時（付いてきた API の鍵が無効など）の断り。払い終えた支払いの再送は止めない。 */
  refuseNewPayment?: (charged?: false | "unknown") => Promise<NextResponse | null>;
  /** この要求の settle が済んだ時に 1 回だけ呼ぶ。 */
  onSettled?: () => void;
};

type CoreCtx<P> = Ctx & { scheme: PaymentScheme<P> };
type Intake<P> = { payment: P; auth: Eip3009Authorization; key: AuthorizationKey; hash: string; target: string };

/** settle_failed: で始まる last_error は「facilitator が失敗と答えたが、放送の前とは言い切れない」行。 */
const SETTLE_FAILED = "settle_failed:";

const realSleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

function json(body: unknown, status: number, headers: Record<string, string>): NextResponse {
  return NextResponse.json(body, { status, headers });
}

/** 409: このヘッダ（または同じ nonce の別の認可）は、別の要求にもう結び付いている。行には触れていない。 */
function conflict(c: Ctx, kind: "binding" | "auth_hash"): NextResponse {
  const body =
    kind === "binding"
      ? {
          error: "payment_bound_to_another_request",
          message:
            "This payment header was first sent with a different request URL, and it is tied to that request. Nothing was settled for this request. " +
            "To get that answer, send this header again to the same URL you first used it with. To check this URL, sign a new payment.",
        }
      : {
          error: "authorization_conflict",
          message:
            "Another signed authorization already uses this nonce. Nothing was settled for this request. Sign a new payment with a fresh nonce.",
        };
  return json(body, 409, c.r.exposeHeaders({}));
}

function resolveByIso(row: Pick<PaymentRow, "validBefore">): string {
  return new Date((row.validBefore + 60) * 1000).toISOString();
}

/** 202: 同じヘッダの別の要求がまだ settle している（待ちきれなかった）。 */
function inProgress(c: Ctx, row: PaymentRow): NextResponse {
  return json(
    {
      error: "payment_in_progress",
      charged: "unknown",
      retry_after: 2,
      resolve_by: resolveByIso(row),
      message:
        "Another request carrying this same payment header is still settling it. Send the same header again in 2 seconds; " +
        "you will not be charged twice. Do not sign a new payment for this check before resolve_by.",
    },
    202,
    c.r.exposeHeaders({ "Retry-After": "2" }),
  );
}

/** 503: 支払いの記録を書けなかったので、settle を送っていない。 */
function recordUnavailable(c: Ctx): NextResponse {
  return json(
    {
      error: "temporarily_unavailable",
      charged: false,
      message:
        "Nothing was settled: the payment record could not be written, so vet402 did not submit your payment. " +
        "Send the same header again in a few seconds; it stays usable until its validBefore.",
    },
    503,
    c.r.exposeHeaders({ "Retry-After": "2" }),
  );
}

/** 503: 行を読めないので、この署名が前に払われたかを言えない。この要求では settle を送っていない。 */
function recordUnreadable(c: Ctx): NextResponse {
  return json(
    {
      error: "temporarily_unavailable",
      charged: "unknown",
      message:
        "The payment record could not be read, so vet402 cannot say whether this payment was used before. This request did not submit it. " +
        "Send the same header again in a few seconds. Do not sign a new payment.",
    },
    503,
    c.r.exposeHeaders({ "Retry-After": "2" }),
  );
}

/** 名簿か鍵の表が読めない。settle 前は charged false。払い済みの再送は already_paid を付ける（再送枠は減らさない）。 */
function manualListUnavailablePaid(c: Ctx, row: PaymentRow | null): NextResponse {
  const paid =
    row && (row.state === "settled" || row.state === "pending" || row.state === "settling");
  return json(
    errorBody({
      error: "temporarily_unavailable",
      charged: false,
      ...(paid ? { already_paid: true } : {}),
      message: "Send the same header again in a few seconds. Do not sign a new payment.",
    }),
    503,
    c.r.exposeHeaders({ "Retry-After": "2" }),
  );
}

/** 202: この署名は使われたか、送った結果がまだ分からない。新しい支払い条件は出さない。 */
function unconfirmed(c: Ctx): NextResponse {
  return json(
    {
      error: "payment_unconfirmed",
      charged: "unknown",
      retry_after: 10,
      message:
        "This payment may have moved money, and the chain does not show the result yet. Send the same header to the same URL again in 10 seconds. " +
        "You get the answer once the payment is found, and you are not charged twice. Do not sign a new payment until then.",
    },
    202,
    c.r.exposeHeaders({ "Retry-After": "10" }),
  );
}

function isChargeable(c: Ctx, answer: Response, body: unknown): boolean {
  return answer.status === 200 && !c.r.isNoRecordAnswer(body);
}

const targetOf = (c: Ctx) => `${c.request.method} ${c.bindingUrl ?? c.resourceUrl}`;

async function buildAnswer(c: Ctx): Promise<{ answer: Response; chargeable: boolean; listUnavailable?: boolean }> {
  const sellerDeps = c.deps.sellerDeps ?? mcpDeps();
  const answer = c.deps.buildAnswer
    ? await c.deps.buildAnswer(c.request)
    : await (c.deps.handleCheck ?? handleCheck)(c.request, sellerDeps);
  const listUnavailable = answer.status === 503 && c.deps.manualListUnavailable?.() === true;
  if (answer.status !== 200) return { answer, chargeable: false, listUnavailable };
  const body = await answer.clone().json().catch(() => null);
  return { answer, chargeable: isChargeable(c, answer, body) };
}

function listUnavailableFromBuilt(
  c: Ctx,
  row: PaymentRow | null,
  built: { listUnavailable?: boolean },
): NextResponse | null {
  return built.listUnavailable ? manualListUnavailablePaid(c, row) : null;
}

async function ledgerFor<P>(c: CoreCtx<P>, payer: string | null): Promise<LedgerEntry> {
  const isOwn = await isOwnOveragePayer({ network: c.scheme.network, payer }, c.deps.ownWalletContext);
  return { rail: "x402", payer, route: c.ledgerRoute ?? PAID_CHECK_ROUTE, isOwnWallet: isOwn };
}

/** 再送に答えを渡す時間（期限 validBefore から）と、呼び手（IP）ごとの回数。 */
export const RESEND_WINDOW_SEC = 86_400;
export const RESEND_LIMIT = 10;

/**
 * 払った後の再送に、答えを渡してよいか。渡すなら give を呼ぶ。答えを作れなかった回は数えない。
 * 断る答えに新しい支払い条件は付けない。
 */
async function withinResendLimit(c: Ctx, row: PaymentRow, give: () => Promise<NextResponse>): Promise<NextResponse> {
  const nowSec = c.deps.clockSec?.() ?? Date.now() / 1000;
  const paid = { charged: row.state === "settled" ? false : "unknown", already_paid: row.state === "settled" ? true : "unknown" };
  if (nowSec > row.validBefore + RESEND_WINDOW_SEC) {
    return json(
      {
        error: "resend_window_over",
        ...paid,
        message:
          "This payment header was used earlier. The same header returns its answer for 24 hours after validBefore, and that time is over. " +
          "This request took no payment. If the answer never reached you, send the transaction hash to support@vet402.com. Sign a new payment only to buy a new answer.",
      },
      410,
      c.r.exposeHeaders({}),
    );
  }
  // 鍵は支払いと IP の hash。支払いの横に生の IP を残さない。
  const caller = ipCounterKey(getClientIp(c.request) ?? "unknown");
  const bucket = `paid-resend:${createHash("sha256").update([row.network, row.payer, row.nonce, caller].join("|")).digest("hex")}`;
  const used = await consumeIpRateLimit(bucket, RESEND_LIMIT, RESEND_WINDOW_SEC * 1000);
  if (used.unavailable) return recordUnreadable(c);
  if (!used.allowed) {
    return json(
      {
        error: "resend_limit_reached",
        ...paid,
        message:
          `This payment header already returned its answer ${RESEND_LIMIT} times to this caller. This request took no payment. ` +
          "Use the answer you have. If you paid and no answer reached you, send the transaction hash to support@vet402.com. Sign a new payment only to buy a new answer.",
      },
      429,
      c.r.exposeHeaders({ "Retry-After": String(used.retryAfter ?? RESEND_WINDOW_SEC) }),
    );
  }
  const res = await give();
  if (res.status !== 200) await refundIpRateLimit(bucket).catch((err) => logServerErrorSafe("paid_resend_refund", err));
  return res;
}

/** 決着済みの行に答えを返す（X-Payment-Status: already_settled。client_usage は数えない）。 */
async function answerAlreadySettled(c: Ctx, row: PaymentRow, built?: { answer: Response; listUnavailable?: boolean }): Promise<NextResponse> {
  const pre = built ?? (await buildAnswer(c));
  const blocked = listUnavailableFromBuilt(c, row, pre);
  if (blocked) return blocked;
  return withinResendLimit(c, row, async () => {
    const { answer } = pre;
    const extra: Record<string, string> = { "X-Payment-Status": "already_settled" };
    if (row.paymentResponse) extra["PAYMENT-RESPONSE"] = row.paymentResponse;
    if (answer.status !== 200) return paidButNoAnswer(c, answer, extra, true);
    return new NextResponse(await answer.text(), { status: answer.status, headers: c.r.answerHeaders(answer, extra) });
  });
}

/** 結果が分からない行に、初回と同じ答えを返す（答えは渡す。X-Payment-Status: unknown）。 */
async function answerUnknown(c: Ctx, built?: { answer: Response }): Promise<NextResponse> {
  const { answer } = built ?? (await buildAnswer(c));
  if (answer.status !== 200) return paidButNoAnswer(c, answer, { "X-Payment-Status": "unknown" }, "unknown");
  return new NextResponse(await answer.text(), { status: answer.status, headers: c.r.answerHeaders(answer, { "X-Payment-Status": "unknown" }) });
}

/** 払った後の再送で、答えを今は作れない時。もう一度払えと読める形にしない。 */
async function paidButNoAnswer(
  c: Ctx,
  answer: Response,
  extra: Record<string, string>,
  charged: true | "unknown",
): Promise<NextResponse> {
  const body = (await answer.clone().json().catch(() => null)) as unknown;
  const headers = c.r.answerHeaders(answer, extra);
  headers.delete("Vet402-Signature");
  return NextResponse.json(
    {
      ...(typeof body === "object" && body !== null && !Array.isArray(body) ? body : { error: "answer_unavailable" }),
      charged,
      message: "This payment was already sent, and the answer could not be built now. Send the same payment header again. Do not sign a new payment.",
    },
    { status: answer.status, headers },
  );
}

function intakeOf<P>(c: CoreCtx<P>, payment: P): Intake<P> {
  const { auth, hash } = c.scheme.signed(payment);
  return { payment, auth, key: authorizationKey(c.scheme.network, auth), hash, target: targetOf(c) };
}

export async function handleBasePaidCore(c: Ctx): Promise<NextResponse> {
  return runPaidCore({ ...c, scheme: baseScheme(c) });
}

/** Base の USDC でない支払い（USDG）を同じ流れで受ける。 */
export async function handleSchemePaidCore<P>(c: Ctx, scheme: PaymentScheme<P>): Promise<NextResponse> {
  return runPaidCore({ ...c, scheme });
}

async function runPaidCore<P>(c: CoreCtx<P>): Promise<NextResponse> {
  const { request, r, deps, scheme } = c;
  let payment: P;
  /** 期限の残りが足りない理由の語。行がある再送は期限を見ない（A6・C3）ので、形だけ読み直して続ける。 */
  let tooLate: string | null = null;
  try {
    payment = scheme.parse(c.paymentSig, deps.clockSec?.());
  } catch (err) {
    if (!(err instanceof BadPayment)) throw err;
    if (err.reason !== "valid_before_too_soon" && err.reason !== "deadline_too_soon") return refuseBeforeSettle(r.payment402(request, err.reason));
    payment = scheme.parseShape(c.paymentSig);
    tooLate = err.reason;
  }

  if (!(await scheme.check(payment))) return refuseBeforeSettle(r.payment402(request, await scheme.mismatchReason(payment)));

  const intake = intakeOf(c, payment);
  let row: PaymentRow | null;
  try {
    row = await deps.store.get(intake.key);
  } catch (err) {
    logServerErrorSafe("payment_core_read", err);
    return recordUnreadable(c);
  }
  if (row) return continueRow(c, intake, row);
  if (tooLate) {
    // 行が無い期限切れのヘッダ: 第三者がすでに提出して payTo へ払われていれば答えを渡す（初見）。それ以外は main と同じ 402。
    const seen = await firstSight(c, intake);
    if (seen.kind === "answer") return seen.response;
    return refuseBeforeSettle(r.payment402(request, tooLate));
  }
  // 新しい nonce だけ（行がある再送は窓を見ない）。窓は今から測る: validBefore を今（サーバの時計）から
  // PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC より先にした署名は受けない。チェーン照合の範囲は validBefore − PRO_USDC_MAX_WINDOW_SEC
  // − PRO_USDC_RANGE_CLOCK_SLACK_SEC（120 秒。サーバの時計がチェーンより進んでいる分）から始まる（pro-usdc-confirm）。
  // 標準の x402 クライアントは validBefore = 今 + maxTimeoutSeconds（120）で署名する。
  const nowSec = deps.clockSec?.() ?? Math.floor(Date.now() / 1000);
  if (Number(intake.auth.validBefore) > nowSec + PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC) {
    return refuseBeforeSettle(r.payment402(request, "valid_before_too_late") as Promise<NextResponse>);
  }

  if (!scheme.configured()) {
    return json({ error: "facilitator_unconfigured", charged: false }, 503, r.exposeHeaders({}));
  }

  try {
    const verified = await scheme.verify(payment);
    if (!verified.isValid) {
      // 読んだ後に同じ認可の行ができていた（同時の別の要求が settle した）: 402 charged:false ではなく、行の答えを返す。
      const now = await deps.store.get(intake.key).catch(() => null);
      if (now) return continueRow(c, intake, now);
      const reason = verified.invalidReason ?? "payment_invalid";
      const seen = await firstSight(c, intake);
      if (seen.kind === "answer") return seen.response;
      // 「使用済み」と言われた署名を、使われていないと言えるのは、チェーンがそう言った時だけ。
      if (nonceWasUsed(reason) && seen.kind !== "failed") return unconfirmed(c);
      if (mayHideUsedNonce(reason) && seen.kind === "undecided") return unconfirmed(c);
      return refuseBeforeSettle(r.payment402(request, reason));
    }
  } catch (err) {
    logServerErrorSafe("paid_check_verify", err);
    // 「課金していない。署名し直して」と言う前に、同じ署名の別の要求が先に進んでいないかを見る。
    let now: PaymentRow | null;
    try {
      now = await deps.store.get(intake.key);
    } catch (readErr) {
      logServerErrorSafe("payment_core_read", readErr);
      return recordUnreadable(c);
    }
    if (now) return continueRow(c, intake, now);
    // USDG（Dexter）の 502 は今の形のまま: packages/rwa/test/x402.test.ts が本文を固定している。
    const detail = scheme.facilitator === "cdp" ? { detail: facilitatorUnavailableDetail(c.minValiditySec ?? MIN_VALIDITY_SECONDS) } : {};
    return json({ error: "facilitator_unavailable", charged: false, ...detail }, 502, r.exposeHeaders({}));
  }

  // verify の後に見る。行が無くても着地している署名は、ここへ来る前に答えを返し終えている。
  const refused = await refuseUnsent(c, intake);
  if (refused) return refused;

  const built = await buildAnswer(c);
  const listBlock = listUnavailableFromBuilt(c, null, built);
  if (listBlock) return listBlock;
  if (!built.chargeable) return r.attachChargedFalse(built.answer, request) as Promise<NextResponse>;
  if (c.now() - c.started > c.settleStartBy) return tooSlow(c, intake);

  const fresh: NewAuthorization = {
    ...intake.key,
    authHash: intake.hash,
    payTo: c.req.payTo.toLowerCase(),
    asset: c.req.asset.toLowerCase(),
    valueAtomic: c.amount,
    validAfter: Number(intake.auth.validAfter),
    validBefore: Number(intake.auth.validBefore),
    product: c.product ?? "paid_check",
    bindingKind: "target",
    bindingValue: intake.target,
    facilitator: scheme.facilitator,
  };
  try {
    const inserted = await deps.store.insertReceived(fresh);
    if (!inserted) {
      const existing = await deps.store.get(intake.key);
      if (existing) return continueRow(c, intake, existing, built);
      return recordUnavailable(c);
    }
  } catch (err) {
    logServerErrorSafe("payment_core_insert", err);
    return recordUnavailable(c);
  }
  return claimAndSettle(c, intake, built);
}

/**
 * 新しく settle しない断り。鍵を読む間に、同じ署名の別の要求が進んでいることがあるので、断る前に行を読み直す。
 * 行が無い時だけ charged:false。送った後の行ならその答え。まだ送っていない行と、読めない時は "unknown"。
 */
async function refuseUnsent<P>(c: CoreCtx<P>, intake: Intake<P>, built?: BuiltAnswer): Promise<NextResponse | null> {
  const refused = await c.refuseNewPayment?.();
  if (!refused) return null;
  try {
    const row = await c.deps.store.get(intake.key);
    if (!row) return refused;
    const unsent = row.state === "received" || (row.state === "settling" && !row.leaseActive && row.settleCalls === 0);
    if (!unsent) return await continueRow(c, intake, row, built);
  } catch (err) {
    logServerErrorSafe("payment_core_read", err);
  }
  return (await c.refuseNewPayment?.("unknown")) ?? refused;
}

/** 締め切りを過ぎたので、この要求では送らない。取られていないと言うのは、今読んで行が無い時だけ。 */
async function tooSlow<P>(c: CoreCtx<P>, intake: Intake<P>): Promise<NextResponse> {
  try {
    return c.r.tooSlow((await c.deps.store.get(intake.key)) ? "unknown" : false);
  } catch (err) {
    logServerErrorSafe("payment_core_read", err);
    return c.r.tooSlow("unknown");
  }
}

/** verify が無効と言った認可: チェーンの読み手があるときだけ、すでに payTo へ払われていないかを見る（初見）。 */
type FirstSight =
  | { kind: "answer"; response: NextResponse }
  /** チェーンが「この署名では払われず、もう動かない」と言った。 */
  | { kind: "failed" }
  /** まだ使われていない。 */
  | { kind: "open" }
  /** 読まなかった・読めなかった・決められない。 */
  | { kind: "undecided" };

async function firstSight<P>(c: CoreCtx<P>, intake: Intake<P>): Promise<FirstSight> {
  const resolver = c.deps.resolver;
  if (!resolver) return { kind: "undecided" };
  const gate = await publicRateLimit(c.request, "payment-chain-read", 10, 60_000);
  if (!gate.ok) return { kind: "undecided" };
  const a = {
    ...intake.key,
    payTo: c.req.payTo.toLowerCase(),
    valueAtomic: c.amount,
    validAfter: Number(intake.auth.validAfter),
    validBefore: Number(intake.auth.validBefore),
  };
  let res;
  try {
    res = await resolver.resolve(a);
  } catch (err) {
    logServerErrorSafe("payment_core_first_sight", err);
    return { kind: "undecided" };
  }
  if (res.kind !== "settled") return { kind: res.kind === "pending" ? "undecided" : res.kind };
  const ledger = await ledgerFor(c, getAddress(intake.auth.from));
  try {
    await c.deps.store.insertFirstSightSettled(
      {
        ...a,
        authHash: intake.hash,
        asset: c.req.asset.toLowerCase(),
        product: c.product ?? "paid_check",
        bindingKind: "target",
        bindingValue: intake.target,
        facilitator: c.scheme.facilitator,
      },
      { tx: res.tx, ledger },
    );
  } catch (err) {
    logServerErrorSafe("payment_record_failed", err);
  }
  const row = await c.deps.store.get(intake.key);
  if (!row) return { kind: "undecided" };
  return { kind: "answer", response: await continueRow(c, intake, row) };
}

/** チェーンが settled / failed なら、その答え。決められなければ null（facilitator は呼ばない）。 */
async function chainDecision<P>(c: CoreCtx<P>, row: PaymentRow, built?: { answer: Response }): Promise<NextResponse | null> {
  const resolved = await tryResolve(c, row);
  if (resolved?.state === "settled") return answerAlreadySettled(c, resolved, built);
  if (resolved?.state === "failed") return c.r.payment402(c.request, resolved.failureReason ?? "payment_failed") as Promise<NextResponse>;
  return null;
}

/** 行がある要求（再送・同時の 2 本目・挿入に負けた要求）。 */
type BuiltAnswer = { answer: Response; chargeable: boolean; listUnavailable?: boolean };

async function continueRow<P>(c: CoreCtx<P>, intake: Intake<P>, first: PaymentRow, built?: BuiltAnswer): Promise<NextResponse> {
  let row = first;
  for (let step = 0; step < 4; step++) {
    if (row.authHash !== intake.hash) return conflict(c, "auth_hash");
    if (row.bindingValue !== intake.target) return conflict(c, "binding");

    switch (row.state) {
      case "settled":
        return answerAlreadySettled(c, row, built);
      case "failed":
        return c.r.payment402(c.request, row.failureReason ?? "payment_failed") as Promise<NextResponse>;
      case "released": {
        const resolved = await tryResolve(c, row);
        if (resolved?.state === "settled") return answerAlreadySettled(c, resolved, built);
        if (resolved?.state === "failed") return c.r.payment402(c.request, resolved.failureReason ?? "payment_failed") as Promise<NextResponse>;
        return c.r.payment402(c.request, row.releaseReason ?? "payment_released") as Promise<NextResponse>;
      }
      case "pending": {
        const decided = await chainDecision(c, row, built);
        if (decided) return decided;
        if (c.withholdOnFailedSettle && row.lastError?.startsWith(SETTLE_FAILED)) return unconfirmed(c);
        const pre = built ?? (await buildAnswer(c));
        const listBlock = listUnavailableFromBuilt(c, row, pre);
        if (listBlock) return listBlock;
        return withinResendLimit(c, row, () => answerUnknown(c, pre));
      }
      case "received": {
        if (c.resolveBeforeResettle) {
          const decided = await chainDecision(c, row, built);
          if (decided) return decided;
        }
        const b = built ?? (await buildAnswer(c));
        const listBlock = listUnavailableFromBuilt(c, row, b);
        if (listBlock) {
          await c.deps.store.releaseReceived(intake.key, intake.hash, "answer_not_chargeable").catch((err) => logServerErrorSafe("payment_core_release", err));
          return listBlock;
        }
        if (!b.chargeable) {
          await c.deps.store.releaseReceived(intake.key, intake.hash, "answer_not_chargeable").catch((err) => logServerErrorSafe("payment_core_release", err));
          return c.r.attachChargedFalse(b.answer, c.request) as Promise<NextResponse>;
        }
        if (c.now() - c.started > c.settleStartBy) return tooSlow(c, intake);
        return claimAndSettle(c, intake, b);
      }
      case "settling": {
        if (!row.leaseActive) {
          if (row.settleCalls === 0) {
            if (c.resolveBeforeResettle) {
              const decided = await chainDecision(c, row, built);
              if (decided) return decided;
            }
            const b = built ?? (await buildAnswer(c));
            const listBlock = listUnavailableFromBuilt(c, row, b);
            if (listBlock) return listBlock;
            if (!b.chargeable) return c.r.attachChargedFalse(b.answer, c.request) as Promise<NextResponse>;
            if (c.now() - c.started > c.settleStartBy) return tooSlow(c, intake);
            return claimAndSettle(c, intake, b);
          }
          // 送った後に持ち主が消えた: 結果が分からないので pending にし、二度目は送らない。
          await c.deps.store.abandonExpired(intake.key, intake.hash).catch((err) => logServerErrorSafe("payment_core_abandon", err));
        } else {
          const waited = await waitForHolder(c, intake.key);
          if (waited === "timeout") return inProgress(c, row);
        }
        const next = await c.deps.store.get(intake.key);
        if (!next) return recordUnavailable(c);
        row = next;
        continue;
      }
    }
  }
  return inProgress(c, row);
}

async function waitForHolder(c: Ctx, key: AuthorizationKey): Promise<"done" | "timeout"> {
  const sleep = c.deps.sleep ?? realSleep;
  const limit = Math.min(c.started + (c.waitForHolderMs ?? WAIT_FOR_HOLDER_MS), c.started + PAID_CHECK_HARD_END_MS - 5_000);
  while (c.now() + POLL_MS <= limit) {
    await sleep(POLL_MS);
    const row = await c.deps.store.get(key);
    if (!row || row.state !== "settling" || !row.leaseActive) return "done";
  }
  return "timeout";
}

async function tryResolve<P>(c: CoreCtx<P>, row: PaymentRow): Promise<PaymentRow | null> {
  const resolver = c.deps.resolver;
  if (!resolver) return null;
  try {
    const res = await resolver.resolve(row);
    if (res.kind !== "settled" && res.kind !== "failed") return null;
    await applyResolution(c.deps.store, row, res, await ledgerFor(c, getAddress(row.payer)));
    return await c.deps.store.get(row);
  } catch (err) {
    logServerErrorSafe("payment_core_resolve", err);
    return null;
  }
}

/** リースを取り、取れた者だけが settle を 1 回送る。負けた者は行の結果で答える。 */
async function claimAndSettle<P>(c: CoreCtx<P>, intake: Intake<P>, built: { answer: Response; chargeable: boolean }): Promise<NextResponse> {
  const { store } = c.deps;
  const refused = await refuseUnsent(c, intake, built);
  if (refused) return refused;
  const token = randomUUID();
  let claimed: PaymentRow | null;
  try {
    claimed = await store.claim(intake.key, intake.hash, token);
  } catch (err) {
    logServerErrorSafe("payment_core_claim", err);
    return recordUnavailable(c);
  }
  if (!claimed) {
    const row = await store.get(intake.key);
    if (!row) return recordUnavailable(c);
    return continueRow(c, intake, row, built);
  }

  let sending: boolean;
  try {
    sending = await store.markSending(intake.key, token);
  } catch (err) {
    logServerErrorSafe("payment_core_mark_sending", err);
    sending = false;
  }
  if (!sending) {
    const row = await store.get(intake.key);
    if (!row) return recordUnavailable(c);
    return continueRow(c, intake, row, built);
  }

  const outcome = await c.scheme.settle(intake.payment);
  const signal = c.scheme.classify(outcome);

  if (signal.kind === "rejected_pre_record") {
    logServerErrorSafe("paid_check_settle_failed_reason", new Error(logSafeReason(signal.reason)));
    try {
      await store.finishReleased(intake.key, token, signal.reason);
    } catch (err) {
      logServerErrorSafe("payment_core_finish", err);
    }
    return c.r.payment402(c.request, signal.reason, outcome.kind === "failed" ? outcome.result : undefined);
  }

  if (signal.kind === "unknown") {
    if (signal.reason) logServerErrorSafe("paid_check_settle_failed_reason", new Error(signal.reason));
    logServerErrorSafe("paid_check_settle_unknown", new Error(signal.detail));
    try {
      await store.finishPending(intake.key, token, signal.reason ? `${SETTLE_FAILED}${signal.reason}` : `settle_unknown:${signal.detail}`);
    } catch (err) {
      // 行は settling のまま。リースが切れた後の再送か sweep が pending にする（二度目は送らない）。
      logServerErrorSafe("payment_core_finish", err);
    }
    if (c.withholdOnFailedSettle && signal.reason) {
      const row = await store.get(intake.key).catch(() => null);
      const readable = c.now() - c.started <= (c.chainReadStartBy ?? 0);
      return (row && readable ? await chainDecision(c, row, built) : null) ?? unconfirmed(c);
    }
    return answerUnknown(c, built);
  }

  // success: facilitator が tx を返した。settled と台帳を 1 文で。落ちても答えは main と同じく渡す（行は settling のまま）。
  const result = signal.result;
  const paymentResponse = b64json(result);
  try {
    const ledger = await ledgerFor(c, payerOf(result) ?? getAddress(intake.auth.from));
    const ok = await store.finishSettled(intake.key, token, { tx: result.transaction, paymentResponse, ledger });
    if (!ok) logServerErrorSafe("payment_record_failed", new Error("finish_settled_lost_lease"));
  } catch (err) {
    logServerErrorSafe("payment_record_failed", err);
  }
  c.onSettled?.();
  let bodyText: string;
  try {
    bodyText = await built.answer.text();
  } catch (err) {
    logServerErrorSafe("paid_answer_after_settle", err);
    return json(
      {
        error: "answer_unavailable",
        charged: "unknown",
        message: "The payment is settled. Send the same payment header again to receive the answer. Do not sign a new payment.",
      },
      503,
      c.r.exposeHeaders({ "Retry-After": "1" }),
    );
  }
  const extra: Record<string, string> = { "X-Payment-Status": "settled", "PAYMENT-RESPONSE": paymentResponse };
  if (signal.bazaarStatus) extra["X-Bazaar-Status"] = signal.bazaarStatus;
  return new NextResponse(bodyText, { status: 200, headers: c.r.answerHeaders(built.answer, extra) });
}
