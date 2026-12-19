// ============================================================
// PAID_CHECK_HARD_END_MS、BaseCoreResponders、BaseCoreDeps、handleBasePaidCore を export する。
// 入口: PAID_CHECK_HARD_END_MS、BaseCoreResponders、BaseCoreDeps、handleBasePaidCore。
// ============================================================
import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getAddress } from "viem";
import { handleCheck } from "@/lib/api/check-handler";
import { publicRateLimit } from "@/lib/api/public-route";
import { mcpDeps } from "@/lib/mcp/deps";
import {
  BadPayment,
  b64json,
  checkSignature as realCheckSignature,
  parsePaymentHeader,
  X402_NETWORK,
  type BasePaymentPayload,
  type BaseUsdcPaymentRequirements,
} from "@/lib/x402/base-usdc";
import { cdpConfigured, payerOf, settlePayment, verifyPayment, type MergeOptions } from "@/lib/x402/cdp-facilitator";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import type { OwnWalletContext } from "@/lib/settlements/own-wallets";
import { authHash, authorizationKey, type AuthorizationKey, type Eip3009Authorization } from "@/lib/payments/core/identity";
import type { LedgerEntry, NewAuthorization, PaymentProduct, PaymentRow, PaymentStore } from "@/lib/payments/core/store";
import { classifyCdpSettle, logSafeReason } from "@/lib/payments/core/cdp-port";
import { applyResolution, type ChainResolver } from "@/lib/payments/core/resolve";
import { PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC } from "@/lib/billing/pro-usdc-plan";
import { isOwnOveragePayer } from "./ledger";
import { PAID_CHECK_ROUTE } from "./config";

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
 * paid_find は answerBoundTarget と resolveBeforeResettle を立てる。settled 済みの別 q/url は
 * 元の URL の答えを返し、payment_already_used の 402 は返さない。
 */

/** 設計書 §2.6: 開始から 57 s で全部を終える（route の maxDuration 60 s）。待つのは min(25 s, HARD_END − 5 s) まで。 */
export const PAID_CHECK_HARD_END_MS = 57_000;
const WAIT_FOR_HOLDER_MS = 25_000;
const POLL_MS = 500;

export type BaseCoreResponders = {
  payment402(request: NextRequest, error?: string): Promise<NextResponse>;
  tooSlow(): NextResponse;
  attachChargedFalse(res: Response, request: Request): Promise<Response>;
  answerHeaders(answer: Response, extra: Record<string, string>): Headers;
  exposeHeaders(extra: Record<string, string>): Record<string, string>;
  isNoRecordAnswer(body: unknown): boolean;
};

export type BaseCoreDeps = {
  store: PaymentStore;
  handleCheck?: typeof handleCheck;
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
   * paid_find。結び付いた URL と違う再送でも 409 にせず、行に残る元の URL の答えを返す。
   * 新しい settle はしない。まだ settle していない別 URL は 409 のまま。
   */
  answerBoundTarget?: boolean;
  /**
   * paid_find。received と、settle を送る前に止まった settling は、先にチェーンを読む。
   * pending はどちらの経路でも読む（resolver が null なら読まない）。
   */
  resolveBeforeResettle?: boolean;
};

type Intake = { payment: BasePaymentPayload; auth: Eip3009Authorization; key: AuthorizationKey; hash: string; target: string };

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

function isChargeable(c: Ctx, answer: Response, body: unknown): boolean {
  return answer.status === 200 && !c.r.isNoRecordAnswer(body);
}

function answerRequest(c: Ctx, row: PaymentRow): NextRequest {
  const bound = `${c.request.method} ${c.resourceUrl}`;
  if (row.bindingValue === bound) return c.request;
  const prefix = `${c.request.method} `;
  if (!row.bindingValue.startsWith(prefix)) return c.request;
  return new NextRequest(row.bindingValue.slice(prefix.length), { headers: c.request.headers });
}

async function buildAnswer(c: Ctx, request: NextRequest = c.request): Promise<{ answer: Response; chargeable: boolean }> {
  const answer = c.deps.buildAnswer
    ? await c.deps.buildAnswer(request)
    : await (c.deps.handleCheck ?? handleCheck)(request, mcpDeps());
  if (answer.status !== 200) return { answer, chargeable: false };
  const body = await answer.clone().json().catch(() => null);
  return { answer, chargeable: isChargeable(c, answer, body) };
}

async function ledgerFor(c: Ctx, payer: string | null): Promise<LedgerEntry> {
  const isOwn = await isOwnOveragePayer({ network: X402_NETWORK, payer }, c.deps.ownWalletContext);
  return { rail: "x402", payer, route: c.ledgerRoute ?? PAID_CHECK_ROUTE, isOwnWallet: isOwn };
}

/** 決着済みの行に答えを返す（X-Payment-Status: already_settled。client_usage は数えない）。 */
async function answerAlreadySettled(
  c: Ctx,
  row: PaymentRow,
  built?: { answer: Response },
  request?: NextRequest,
): Promise<NextResponse> {
  const { answer } = built ?? (await buildAnswer(c, request ?? c.request));
  const extra: Record<string, string> = { "X-Payment-Status": "already_settled" };
  if (row.paymentResponse) extra["PAYMENT-RESPONSE"] = row.paymentResponse;
  return new NextResponse(await answer.text(), { status: answer.status, headers: c.r.answerHeaders(answer, extra) });
}

/** 結果が分からない行に、初回と同じ答えを返す（答えは渡す。X-Payment-Status: unknown）。 */
async function answerUnknown(c: Ctx, built?: { answer: Response }, request?: NextRequest): Promise<NextResponse> {
  const { answer } = built ?? (await buildAnswer(c, request ?? c.request));
  return new NextResponse(await answer.text(), { status: answer.status, headers: c.r.answerHeaders(answer, { "X-Payment-Status": "unknown" }) });
}

/** 解読。行がある再送は窓を見ない（A6・C3）: 期限の理由で落ちたら、期限を見ない時計で読み直し、行があるときだけ続ける。 */
function parse(c: Ctx, clockSec: number | undefined): BasePaymentPayload {
  return parsePaymentHeader(c.paymentSig, clockSec, c.req);
}

function intakeOf(c: Ctx, payment: BasePaymentPayload): Intake {
  const auth = (payment.payload as { authorization: Eip3009Authorization }).authorization;
  return {
    payment,
    auth,
    key: authorizationKey(X402_NETWORK, auth),
    hash: authHash(auth),
    target: `${c.request.method} ${c.resourceUrl}`,
  };
}

export async function handleBasePaidCore(c: Ctx): Promise<NextResponse> {
  const { request, r, deps } = c;
  const check = deps.checkSignature ?? realCheckSignature;
  let payment: BasePaymentPayload;
  let expiredRetry = false;
  try {
    payment = parse(c, deps.clockSec?.());
  } catch (err) {
    if (!(err instanceof BadPayment)) throw err;
    const relaxed = err.reason === "valid_before_too_soon" ? relaxedParse(c) : null;
    if (!relaxed) return r.payment402(request, err.reason) as Promise<NextResponse>;
    payment = relaxed;
    expiredRetry = true;
  }

  if (!(await check(payment))) return r.payment402(request, "signature_does_not_match_from") as Promise<NextResponse>;

  const intake = intakeOf(c, payment);
  let row: PaymentRow | null;
  try {
    row = await deps.store.get(intake.key);
  } catch (err) {
    logServerErrorSafe("payment_core_read", err);
    return recordUnavailable(c);
  }
  if (row) return continueRow(c, intake, row);
  if (expiredRetry) {
    // 行が無い期限切れのヘッダ: 第三者がすでに提出して payTo へ払われていれば答えを渡す（初見）。それ以外は main と同じ 402。
    const first = await firstSight(c, intake);
    if (first) return first;
    return r.payment402(request, "valid_before_too_soon") as Promise<NextResponse>;
  }
  // 新しい nonce だけ（行がある再送は窓を見ない）。窓は今から測る: validBefore を今（サーバの時計）から
  // PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC より先にした署名は受けない。チェーン照合の範囲は validBefore − PRO_USDC_MAX_WINDOW_SEC
  // − PRO_USDC_RANGE_CLOCK_SLACK_SEC（120 秒。サーバの時計がチェーンより進んでいる分）から始まる（pro-usdc-confirm）。
  // 標準の x402 クライアントは validBefore = 今 + maxTimeoutSeconds（120）で署名する。
  const nowSec = deps.clockSec?.() ?? Math.floor(Date.now() / 1000);
  if (Number(intake.auth.validBefore) > nowSec + PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC) {
    return r.payment402(request, "valid_before_too_late") as Promise<NextResponse>;
  }

  if (!cdpConfigured()) {
    return json({ error: "facilitator_unconfigured", charged: false }, 503, r.exposeHeaders({}));
  }

  try {
    const verified = await (deps.verifyPayment ?? verifyPayment)(payment, c.resourceUrl, fetch, c.req, c.merge);
    if (!verified.isValid) {
      // 読んだ後に同じ認可の行ができていた（同時の別の要求が settle した）: 402 charged:false ではなく、行の答えを返す。
      const now = await deps.store.get(intake.key).catch(() => null);
      if (now) return continueRow(c, intake, now);
      const first = await firstSight(c, intake);
      if (first) return first;
      return r.payment402(request, verified.invalidReason ?? "payment_invalid") as Promise<NextResponse>;
    }
  } catch (err) {
    logServerErrorSafe("paid_check_verify", err);
    return json({ error: "facilitator_unavailable", charged: false }, 502, r.exposeHeaders({}));
  }

  const built = await buildAnswer(c);
  if (!built.chargeable) return r.attachChargedFalse(built.answer, request) as Promise<NextResponse>;
  if (c.now() - c.started > c.settleStartBy) return r.tooSlow();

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

function relaxedParse(c: Ctx): BasePaymentPayload | null {
  try {
    const raw = JSON.parse(Buffer.from(c.paymentSig, "base64").toString("utf8")) as {
      payload?: { authorization?: { validAfter?: unknown } };
    };
    const va = raw?.payload?.authorization?.validAfter;
    if (typeof va !== "string" || !/^\d+$/.test(va)) return null;
    return parse(c, Number(va));
  } catch {
    return null;
  }
}

/** verify が無効と言った認可: チェーンの読み手があるときだけ、すでに payTo へ払われていないかを見る（初見）。 */
async function firstSight(c: Ctx, intake: Intake): Promise<NextResponse | null> {
  const resolver = c.deps.resolver;
  if (!resolver) return null;
  const gate = await publicRateLimit(c.request, "payment-chain-read", 10, 60_000);
  if (!gate.ok) return null;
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
    return null;
  }
  if (res.kind !== "settled") return null;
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
      },
      { tx: res.tx, ledger },
    );
  } catch (err) {
    logServerErrorSafe("payment_record_failed", err);
  }
  const row = await c.deps.store.get(intake.key);
  if (!row) return null;
  return continueRow(c, intake, row);
}

/** チェーンが settled / failed なら、その答え。決められなければ null（facilitator は呼ばない）。 */
async function chainDecision(c: Ctx, row: PaymentRow, request: NextRequest, built?: { answer: Response }): Promise<NextResponse | null> {
  const resolved = await tryResolve(c, row);
  if (resolved?.state === "settled") return answerAlreadySettled(c, resolved, built, request);
  if (resolved?.state === "failed") return c.r.payment402(c.request, resolved.failureReason ?? "payment_failed") as Promise<NextResponse>;
  return null;
}

/** 行がある要求（再送・同時の 2 本目・挿入に負けた要求）。 */
async function continueRow(c: Ctx, intake: Intake, first: PaymentRow, built?: { answer: Response; chargeable: boolean }): Promise<NextResponse> {
  let row = first;
  for (let step = 0; step < 4; step++) {
    if (row.authHash !== intake.hash) return conflict(c, "auth_hash");
    const sameBinding = row.bindingValue === intake.target;
    if (!sameBinding && !c.answerBoundTarget) return conflict(c, "binding");
    const request = answerRequest(c, row);
    const replayBuilt = sameBinding ? built : undefined;

    switch (row.state) {
      case "settled":
        return answerAlreadySettled(c, row, replayBuilt, request);
      case "failed":
        return c.r.payment402(c.request, row.failureReason ?? "payment_failed") as Promise<NextResponse>;
      case "released": {
        const resolved = await tryResolve(c, row);
        if (resolved?.state === "settled") return answerAlreadySettled(c, resolved, built);
        if (resolved?.state === "failed") return c.r.payment402(c.request, resolved.failureReason ?? "payment_failed") as Promise<NextResponse>;
        return c.r.payment402(c.request, row.releaseReason ?? "payment_released") as Promise<NextResponse>;
      }
      case "pending": {
        const decided = await chainDecision(c, row, request, replayBuilt);
        if (decided) return decided;
        return answerUnknown(c, replayBuilt, request);
      }
      case "received": {
        if (c.resolveBeforeResettle) {
          const decided = await chainDecision(c, row, request, replayBuilt);
          if (decided) return decided;
        }
        if (!sameBinding) return conflict(c, "binding");
        const b = built ?? (await buildAnswer(c));
        if (!b.chargeable) {
          await c.deps.store.releaseReceived(intake.key, intake.hash, "answer_not_chargeable").catch((err) => logServerErrorSafe("payment_core_release", err));
          return c.r.attachChargedFalse(b.answer, c.request) as Promise<NextResponse>;
        }
        if (c.now() - c.started > c.settleStartBy) return c.r.tooSlow();
        return claimAndSettle(c, intake, b);
      }
      case "settling": {
        if (!row.leaseActive) {
          if (row.settleCalls === 0) {
            if (c.resolveBeforeResettle) {
              const decided = await chainDecision(c, row, request, replayBuilt);
              if (decided) return decided;
            }
            if (!sameBinding) return conflict(c, "binding");
            const b = built ?? (await buildAnswer(c));
            if (!b.chargeable) return c.r.attachChargedFalse(b.answer, c.request) as Promise<NextResponse>;
            if (c.now() - c.started > c.settleStartBy) return c.r.tooSlow();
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
  const limit = Math.min(c.started + WAIT_FOR_HOLDER_MS, c.started + PAID_CHECK_HARD_END_MS - 5_000);
  while (c.now() + POLL_MS <= limit) {
    await sleep(POLL_MS);
    const row = await c.deps.store.get(key);
    if (!row || row.state !== "settling" || !row.leaseActive) return "done";
  }
  return "timeout";
}

async function tryResolve(c: Ctx, row: PaymentRow): Promise<PaymentRow | null> {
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
async function claimAndSettle(c: Ctx, intake: Intake, built: { answer: Response; chargeable: boolean }): Promise<NextResponse> {
  const { store } = c.deps;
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

  const outcome = await (c.deps.settlePayment ?? settlePayment)(intake.payment, c.resourceUrl, fetch, c.req, c.merge);
  const signal = classifyCdpSettle(outcome);

  if (signal.kind === "rejected_pre_record") {
    logServerErrorSafe("paid_check_settle_failed_reason", new Error(logSafeReason(signal.reason)));
    try {
      await store.finishReleased(intake.key, token, signal.reason);
    } catch (err) {
      logServerErrorSafe("payment_core_finish", err);
    }
    return c.r.payment402(c.request, signal.reason) as Promise<NextResponse>;
  }

  if (signal.kind === "unknown") {
    if (signal.reason) logServerErrorSafe("paid_check_settle_failed_reason", new Error(signal.reason));
    logServerErrorSafe("paid_check_settle_unknown", new Error(signal.detail));
    try {
      await store.finishPending(intake.key, token, signal.reason ? `settle_failed:${signal.reason}` : `settle_unknown:${signal.detail}`);
    } catch (err) {
      // 行は settling のまま。リースが切れた後の再送か sweep が pending にする（二度目は送らない）。
      logServerErrorSafe("payment_core_finish", err);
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
