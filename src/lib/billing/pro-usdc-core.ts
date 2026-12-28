// ============================================================
// ProAccount、ProCoreDeps、handleProUsdcUnsigned、handleProUsdcSigned、buildProCtx、effectiveAccountPlan を export する。
// 入口: ProAccount、ProCoreDeps、handleProUsdcUnsigned、handleProUsdcSigned、buildProCtx、effectiveAccountPlan。
// ============================================================
import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getAddress } from "viem";
import {
  BadPayment,
  b64json,
  checkSignature,
  parsePaymentShape,
  paymentClockRefusal,
  paymentRequirements,
  type BasePaymentPayload,
} from "@/lib/x402/base-usdc";
import {
  EOA_ONLY_SHORT,
  AUTHORIZATION_USED_BEFORE_RECORDED,
  USED_BEFORE_RECORDED_DETAIL,
  nextStepAfterSettleRefusal,
  nextStepFor,
  nonceWasUsed,
  signatureRefusal,
} from "@/lib/x402/next-step";
import { cdpConfigured, payerOf, settlePayment, verifyPayment, type MergeOptions } from "@/lib/x402/cdp-facilitator";
import { signedJson } from "@/lib/signing/response-signature";
import { authHash, authorizationKey, type AuthorizationKey, type Eip3009Authorization } from "@/lib/payments/core/identity";
import { applyResolution, type ChainResolver } from "@/lib/payments/core/resolve";
import type { LedgerEntry, NewAuthorization, PaymentRow, PaymentStore } from "@/lib/payments/core/store";
import { classifyCdpSettle } from "@/lib/payments/core/cdp-port";
import { isOwnOveragePayer } from "@/lib/paid-check/ledger";
import { isUniqueViolationOf } from "@/lib/db/pg-errors";
import type { OwnWalletContext } from "@/lib/settlements/own-wallets";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { proUsdcClientCapNote } from "./pro-usdc-copy";
import { confirmAccountOpenRows, type AccountOpenDecision, type ProOpenHold } from "./pro-open-confirm";
import {
  PLAN_MAX_TIMEOUT_SEC,
  PLAN_MIN_VALIDITY_SEC,
  PRO_USDC_AFTER_SETTLE_MS,
  PRO_USDC_DEADLINE_MS,
  PRO_USDC_MAX_SWEEP_ROWS,
  PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC,
  PRO_USDC_MAX_WINDOW_SEC,
  PRO_USDC_NETWORK,
  PRO_USDC_PATH,
  PRO_USDC_PAY_TO,
  PRO_USDC_PERIOD_DAYS,
  PRO_USDC_PRICE_ATOMIC,
  PRO_USDC_ROUTE,
  PRO_USDC_SETTLE_START_BY_MS,
  effectivePlanForKey,
  PRO_USDC_CONFIRM_SEC,
} from "./pro-usdc-plan";
import { openSendGate, preflightCardRefusal, type SendGateReaders } from "./pro-send-gate";
import { uncharged } from "./pro-uncharged";

export type ProAccount = {
  id: string;
  plan: string;
  stripeSubscriptionId: string | null;
  stripeCustomerId?: string | null;
  proUntil: Date | null;
};

const EXPOSE = "WWW-Authenticate, PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Payment-Status";
const MIN_RESOLVE_MS = 3_000;
const SWEEP_ROW_BUDGET_MS = 15_000;
const noStore = { "Cache-Control": "no-store" } as const;

export type ProCoreDeps = {
  store: PaymentStore;
  account: ProAccount;
  apiKeyId: string;
  resolver?: ChainResolver | null;
  ownWalletContext?: OwnWalletContext | null;
  cdpConfigured?: typeof cdpConfigured;
  verifyPayment?: typeof verifyPayment;
  settlePayment?: typeof settlePayment;
  sleep?: (ms: number) => Promise<void>;
  clockMs?: () => number;
  loadAccount: (accountId: string) => Promise<ProAccount | null>;
  stripeLivingCheck: SendGateReaders["stripeLivingCheck"];
  expireStripeCheckouts: (customerId: string) => Promise<void>;
};

/** 時計だけを持つ形。鍵なし Pro も同じ答えを使う。 */
type Clock = { now: () => number };

type Ctx = {
  request: NextRequest;
  deps: ProCoreDeps;
  started: number;
  now: () => number;
  req: ReturnType<typeof paymentRequirements>;
  merge: MergeOptions;
  claimAttempts?: number;
};

function sendReaders(deps: ProCoreDeps): SendGateReaders {
  return {
    loadAccount: deps.loadAccount,
    expireStripeCheckouts: deps.expireStripeCheckouts,
    stripeLivingCheck: deps.stripeLivingCheck,
  };
}

function msLeft(c: Ctx): number {
  return PRO_USDC_DEADLINE_MS - (c.now() - c.started);
}

function json(body: unknown, status: number, headers: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, { status, headers: { ...noStore, ...headers } });
}

/** 生きているリースのあいだ、結果を確かめに来る秒数。リースそのもの（62 秒）は変えない。 */
const SETTLING_RETRY_AFTER_SEC = 30;

function validUntilIso(validBeforeSec: number): string {
  return new Date(validBeforeSec * 1000).toISOString();
}

function previousAuthorizationLive(c: Clock, validBeforeSec: number): NextResponse {
  const nowSec = Math.floor(c.now() / 1000);
  const until = validUntilIso(validBeforeSec);
  const retryAfter = Math.max(1, validBeforeSec - nowSec);
  return json(
    {
      error: "previous_authorization_live",
      charged: false,
      previous_authorization_valid_until: until,
      retry_after: retryAfter,
      detail: `The previous signature is valid until ${until}. Add USDC and send that same signature again to pay. You can pay with a new signature after ${validUntilIso(validBeforeSec + PRO_USDC_CONFIRM_SEC)}.`,
    },
    202,
    { "Retry-After": String(retryAfter) },
  );
}

/** 旧トリガー（2026-12-11-payment-core.sql）が released → settling を拒んだとき。settle は呼ばない。 */
function errorText(err: unknown): string {
  const parts: string[] = [];
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (typeof current !== "object" || current === null) break;
    const message = (current as { message?: unknown }).message;
    if (typeof message === "string") parts.push(message);
    current = "cause" in current ? (current as { cause?: unknown }).cause : undefined;
  }
  return parts.join(" ");
}

export function isReleasedToSettlingRefused(err: unknown): boolean {
  return /released -> settling refused \(rule 4\)/.test(errorText(err));
}

export function releasedResendDeferred(c: Clock, validBeforeSec: number): NextResponse {
  const until = validUntilIso(validBeforeSec);
  const retryAfter = Math.max(1, validBeforeSec - Math.floor(c.now() / 1000));
  return json(
    {
      error: "previous_authorization_live",
      charged: false,
      previous_authorization_valid_until: until,
      retry_after: retryAfter,
      detail: `The previous signature is valid until ${until}. You can start a new payment after ${validUntilIso(validBeforeSec + PRO_USDC_CONFIRM_SEC)}. Pay again then.`,
    },
    202,
    { "Retry-After": String(retryAfter) },
  );
}

function settlingWait(c: Clock, validBeforeSec: number): NextResponse {
  const until = validUntilIso(validBeforeSec);
  return json(
    {
      error: "pro_grant_pending",
      charged: "unknown",
      previous_authorization_valid_until: until,
      retry_after: SETTLING_RETRY_AFTER_SEC,
      detail: "A payment is settling. Check the result in a few tens of seconds. Do not start a new payment until then.",
    },
    202,
    { "Retry-After": String(SETTLING_RETRY_AFTER_SEC) },
  );
}

export function answerHold(c: Clock, hold: ProOpenHold): NextResponse {
  if (hold.shape === "previous_authorization_live") return previousAuthorizationLive(c, hold.untilSec);
  if (hold.shape === "settling") return settlingWait(c, hold.untilSec);
  const until = validUntilIso(hold.untilSec);
  const retryAfter = Math.max(1, hold.untilSec - Math.floor(c.now() / 1000));
  const detail = hold.confirmWindow
    ? `Do not pay again. This payment is still being confirmed until ${until}. After that time you can pay with a new signature.`
    : "Do not pay again. This payment is still being confirmed.";
  return json(
    {
      error: "pro_grant_pending",
      charged: "unknown",
      previous_authorization_valid_until: until,
      retry_after: retryAfter,
      detail,
    },
    202,
    { "Retry-After": String(retryAfter) },
  );
}

async function answerGrant(
  c: Ctx,
  body: { periodEnd: string | null; extended: boolean; plan: string; tx: string },
  newSignature = false,
): Promise<NextResponse> {
  return (await signedJson(c.request, newSignature ? { ...grantedBody(body), ...NEW_SIGNATURE_NOT_USED } : grantedBody(body), {
    status: 200,
    headers: { ...noStore, "X-Payment-Status": "already_recorded" },
  })) as NextResponse;
}

/** 同じ口座のほかの支払いが動いている間は、この署名を settle しない（2026-12-23 監査 中4）。 */
export const ONE_OPEN_PRO_INDEX = "payment_authorizations_one_open_pro_per_account";

export function anotherPaymentInProgress(): NextResponse {
  return json(
    {
      error: "another_payment_in_progress",
      charged: false,
      detail:
        "Another payment for this account was being settled at the same time. This signature was not charged. Send this same signature again to read the result: if the other payment settled, this one is not used.",
    },
    202,
    { "Retry-After": "5" },
  );
}

/**
 * 自分の行を取った後、facilitator に送る前に呼ぶ。同時の 2 本はどちらも先に自分の行を取るので、少なくとも後から
 * 読む方が相手を見る。両方が止まることはあっても、両方が送ることはない。DB の一意の索引（ONE_OPEN_PRO_INDEX）が無い間もこれで止まる。
 */
export async function yieldToRivalPayment(
  store: PaymentStore,
  key: AuthorizationKey,
  accountId: string,
  token: string,
  elapsedMs: number,
): Promise<NextResponse | null> {
  if ((await store.countProRivals(key, accountId, elapsedMs)) === 0) return null;
  await store.finishReleased(key, token, "held_for_other_payment");
  return anotherPaymentInProgress();
}

/** 前の支払いがチェーンで見つかり、今送られた新しい署名は使わなかったとき。 */
export const NEW_SIGNATURE_NOT_USED = {
  new_signature_charged: false,
  detail: "Another payment for this account settled on chain. This signature was not used.",
} as const;

/** settle の返事が分からない・記録が途中のとき。払い直すと 2 回目の支払いになる。 */
export const SAME_PRO_SIGNATURE_DETAIL =
  "Do not pay again. Send the same PAYMENT-SIGNATURE to read the result, also after it expires. A new signature is a second payment.";

/**
 * お金は受け取った。プランの付与の書き込みだけが終わっていない時の次の手（Pro・鍵なし Pro・売り手枠で同じ）。
 * 付与は同じ署名の再送か 5 分ごとの見回りで 1 回だけ書かれる。
 */
export const PAID_NOT_GRANTED_DETAIL =
  "vet402 received this payment and the plan is not written yet. Do not sign a new payment. Send the same PAYMENT-SIGNATURE again to finish the plan. It is not charged a second time. vet402 also tries again on its own. If the plan is still missing after 15 minutes, write to support@vet402.com with this transaction.";

/** 署名なしも署名付きも、新しい nonce の前に同じ確認を通す。clear のときだけ新しい支払いへ進む。 */
async function gateNewProNonce(c: Ctx): Promise<AccountOpenDecision> {
  return confirmAccountOpenRows({
    store: c.deps.store,
    resolver: c.deps.resolver ?? null,
    accountId: c.deps.account.id,
    ledgerFor: (row) => ledgerFor(c, getAddress(row.payer)),
    nowMs: c.now(),
    rowBudgetMs: () => Math.min(msLeft(c) - PRO_USDC_AFTER_SETTLE_MS, SWEEP_ROW_BUDGET_MS),
    minResolveMs: MIN_RESOLVE_MS,
    maxRows: PRO_USDC_MAX_SWEEP_ROWS,
  });
}

async function answerGate(c: Ctx, decision: AccountOpenDecision, newSignature = false): Promise<NextResponse | null> {
  if (decision.kind === "granted") return answerGrant(c, decision, newSignature);
  if (decision.kind === "already") {
    return answerGrant(c, {
      periodEnd: c.deps.account.proUntil?.toISOString() ?? null,
      extended: false,
      tx: decision.tx,
      plan: c.deps.account.plan,
    }, newSignature);
  }
  if (decision.kind === "hold") return answerHold(c, decision.hold);
  return null;
}

function proUsdcRequirements() {
  return paymentRequirements({ amount: PRO_USDC_PRICE_ATOMIC, payTo: PRO_USDC_PAY_TO, maxTimeoutSeconds: PLAN_MAX_TIMEOUT_SEC });
}

function challenge(error?: string) {
  const accepts = [proUsdcRequirements()];
  return {
    x402Version: 2 as const,
    ...(error ? { error } : {}),
    resource: {
      url: `https://vet402.com${PRO_USDC_PATH}`,
      description:
        "30 days of vet402 Pro for the account that owns this API key. 49 USDC on Base (eip155:8453), scheme exact, no automatic renewal." +
        ` ${EOA_ONLY_SHORT} ${proUsdcClientCapNote()}`,
      mimeType: "application/json",
      serviceName: "vet402 Pro",
    },
    accepts,
  };
}

function payment402(c: Ctx, error?: string): NextResponse {
  const body = challenge(error);
  return json(body, 402, { "Access-Control-Expose-Headers": EXPOSE, "PAYMENT-REQUIRED": b64json(body) });
}

async function refuse402(
  c: Ctx,
  reason: string,
  detail: string | null = nextStepFor(reason),
  intake?: ReturnType<typeof intakeOf>,
): Promise<NextResponse> {
  const res = await attachChargedFalse(payment402(c, reason), c.request, detail);
  if (intake) return withUncharged(c, intake.key, intake, res);
  return res;
}

async function attachChargedFalse(res: Response, request: Request, detail: string | null = null): Promise<NextResponse> {
  const body = await res.clone().json().catch(() => ({}));
  const merged = { ...(typeof body === "object" && body !== null ? body : {}), charged: false, ...(detail ? { detail } : {}) };
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "no-store");
  headers.delete("content-length");
  if (headers.has("Vet402-Signature")) {
    headers.delete("Vet402-Signature");
    return (await signedJson(request, merged, { status: res.status, headers })) as NextResponse;
  }
  return NextResponse.json(merged, { status: res.status, headers });
}

/** 試験と先読み: 要求の始めに読んだ口座でカード側だけを見る（設計 E）。 */
export async function proStripeExpireAndGate(
  request: NextRequest,
  account: ProAccount,
  deps: Pick<ProCoreDeps, "stripeLivingCheck" | "expireStripeCheckouts">,
): Promise<NextResponse | null> {
  return preflightCardRefusal({
    request,
    account,
    readers: {
      loadAccount: async () => account,
      expireStripeCheckouts: deps.expireStripeCheckouts,
      stripeLivingCheck: deps.stripeLivingCheck,
    },
    json,
    attachChargedFalse: (res, detail) => attachChargedFalse(res, request, detail),
  });
}

async function stripeProGate(c: Ctx): Promise<NextResponse | null> {
  return preflightCardRefusal({
    request: c.request,
    account: c.deps.account,
    readers: sendReaders(c.deps),
    json,
    attachChargedFalse: (res, detail) => attachChargedFalse(res, c.request, detail),
  });
}

function jsonUnknown(): NextResponse {
  return json(
    { error: "temporarily_unavailable", charged: "unknown", detail: SAME_PRO_SIGNATURE_DETAIL },
    503,
    { "Retry-After": "2" },
  );
}

async function withUncharged(
  c: Ctx,
  key: AuthorizationKey,
  intake: ReturnType<typeof intakeOf>,
  res: NextResponse,
): Promise<NextResponse> {
  return uncharged({
    store: c.deps.store,
    key,
    response: res,
    jsonUnknown: () => jsonUnknown(),
    continueRow: (row) => continueRow(c, intake, row),
  });
}

/** Stripe を読む間に、同じ署名の別の要求が送った・送ったかもしれない・終えた行。まだ誰も送っていない行は含めない。 */
export function rowMovedOn(row: PaymentRow | null): row is PaymentRow {
  return !!row && (["settled", "failed", "pending"].includes(row.state) || (row.state === "settling" && (row.leaseActive || row.settleCalls > 0)));
}

function grantedBody(input: { periodEnd: string | null; extended: boolean; tx: string; plan?: string }) {
  return {
    ok: true,
    plan: input.plan === "scale" ? "scale" : "pro",
    period_end: input.periodEnd,
    extended: input.extended,
    tx: input.tx,
    days: PRO_USDC_PERIOD_DAYS,
  };
}

async function ledgerFor(c: Ctx, payer: string | null): Promise<LedgerEntry> {
  const isOwn = await isOwnOveragePayer({ network: PRO_USDC_NETWORK, payer }, c.deps.ownWalletContext);
  return { rail: "x402", payer, route: PRO_USDC_ROUTE, isOwnWallet: isOwn };
}

async function tryGrant(c: Ctx, key: AuthorizationKey, tx: string): Promise<NextResponse> {
  const granted = await c.deps.store.fulfillProGrant(key, new Date(c.now()).toISOString(), PRO_USDC_PERIOD_DAYS).catch((error) => {
    logServerErrorSafe("pro_grant_failed", error);
    return null;
  });
  if (!granted) {
    return json({ error: "pro_grant_pending", charged: true, tx, detail: PAID_NOT_GRANTED_DETAIL }, 503, { "Retry-After": "2" });
  }
  return (await signedJson(c.request, grantedBody({ ...granted, tx }), {
    status: 200,
    headers: { ...noStore, "X-Payment-Status": granted.extended ? "settled" : "already_recorded" },
  })) as NextResponse;
}

async function resolveRow(c: Ctx, row: PaymentRow): Promise<PaymentRow | null> {
  const resolver = c.deps.resolver;
  if (!resolver) return null;
  const res = await resolver.resolve(row);
  if (res.kind !== "settled" && res.kind !== "failed") return null;
  const payer = getAddress(row.payer);
  await applyResolution(c.deps.store, row, res, await ledgerFor(c, payer));
  return c.deps.store.get(row);
}

export async function handleProUsdcUnsigned(c: Ctx): Promise<NextResponse> {
  const { account, store } = c.deps;
  const atIso = new Date(c.now()).toISOString();
  const swept = await store.fulfillOutstandingProGrants(account.id, atIso, PRO_USDC_PERIOD_DAYS);
  const decision = await gateNewProNonce(c);
  if (decision.kind === "granted" && decision.extended) return answerGrant(c, decision);
  if (swept?.extended) return answerGrant(c, swept);
  if (decision.kind === "granted") return answerGrant(c, decision);
  if (swept) return answerGrant(c, swept);
  const held = await answerGate(c, decision);
  if (held) return held;
  const stripeGate = await stripeProGate(c);
  if (stripeGate) return stripeGate;
  return payment402(c);
}

function intakeOf(c: Ctx, payment: BasePaymentPayload, accountId: string): {
  payment: BasePaymentPayload;
  auth: Eip3009Authorization;
  key: AuthorizationKey;
  hash: string;
  fresh: NewAuthorization;
} {
  const auth = (payment.payload as { authorization: Eip3009Authorization }).authorization;
  const key = authorizationKey(PRO_USDC_NETWORK, auth);
  return {
    payment,
    auth,
    key,
    hash: authHash(auth),
    fresh: {
      ...key,
      authHash: authHash(auth),
      payTo: c.req.payTo.toLowerCase(),
      asset: c.req.asset.toLowerCase(),
      valueAtomic: PRO_USDC_PRICE_ATOMIC,
      validAfter: Number(auth.validAfter),
      validBefore: Number(auth.validBefore),
      product: "pro_usdc",
      bindingKind: "account",
      bindingValue: accountId,
      apiKeyId: c.deps.apiKeyId,
    },
  };
}

/** 期限後の同じ署名。新しい nonce の前と同じ確定を通す。clear のときだけ charged:false の 402。 */
async function answerReleasedPastValidity(c: Ctx, key: AuthorizationKey): Promise<NextResponse> {
  const answered = await answerGate(c, await gateNewProNonce(c));
  if (answered) return answered;
  const latest = await c.deps.store.get(key);
  return refuse402(c, latest?.failureReason ?? latest?.releaseReason ?? "payment_released");
}

/** 断った署名の代わりに払われた支払いの結果。無ければ null（この署名でまだ払える）。 */
export async function proSiblingGrant(
  store: PaymentStore,
  key: AuthorizationKey,
  accountId: string,
  nowMs: number,
): Promise<{ periodEnd: string | null; extended: boolean; plan: string; tx: string } | null> {
  const own = await store.get(key);
  const sibling = await store.proSettledSibling(key, accountId, own?.releaseReason !== "answered_by_other_payment");
  if (!sibling?.tx) return null;
  const granted = await store.fulfillProGrant(sibling, new Date(nowMs).toISOString(), PRO_USDC_PERIOD_DAYS);
  return granted ? { ...granted, tx: sibling.tx } : null;
}

/** この署名を断ってから、同じ口座の別の署名が払われていれば、その結果を返す。この署名では引かない。 */
async function paidBySibling(c: Ctx, key: AuthorizationKey): Promise<NextResponse | null> {
  const paid = await proSiblingGrant(c.deps.store, key, c.deps.account.id, c.now());
  if (paid) return answerGrant(c, paid, true);
  const row = await c.deps.store.get(key);
  if (row?.releaseReason === "held_for_other_payment" || row?.releaseReason === "answered_by_other_payment") {
    return answerGate(c, await gateNewProNonce(c), true);
  }
  return null;
}

async function continueRow(c: Ctx, intake: ReturnType<typeof intakeOf>, row: PaymentRow): Promise<NextResponse> {
  if (row.authHash !== intake.hash) {
    return attachChargedFalse(
      json({ error: "authorization_conflict", message: "Another signed authorization already uses this nonce." }, 409),
      c.request,
    );
  }
  if (row.bindingValue !== c.deps.account.id) {
    return attachChargedFalse(json({ error: "payment_already_used" }, 409), c.request);
  }
  if (row.fulfilledAt && row.tx) {
    return (await signedJson(c.request, grantedBody({ periodEnd: c.deps.account.proUntil?.toISOString() ?? null, extended: false, tx: row.tx, plan: c.deps.account.plan }), {
      status: 200,
      headers: { ...noStore, "X-Payment-Status": "already_recorded" },
    })) as NextResponse;
  }
  if (row.state === "settled" && row.tx) return tryGrant(c, intake.key, row.tx);
  if (row.state === "failed") return refuse402(c, row.failureReason ?? "payment_failed");
  if (row.state === "released") {
    const paid = await paidBySibling(c, intake.key);
    if (paid) return paid;
    if (row.releaseReason !== "answered_by_other_payment" && Math.floor(c.now() / 1000) < row.validBefore) {
      return claimAndSettle(c, intake);
    }
    return answerReleasedPastValidity(c, intake.key);
  }
  if (row.state === "settling" && row.leaseActive) return settlingWait(c, row.validBefore);
  if (row.state === "pending" || row.state === "received" || row.state === "settling") {
    const resolved = await resolveRow(c, row);
    const latest = resolved ?? (await c.deps.store.get(intake.key));
    if (latest?.state === "settled" && latest.tx) return tryGrant(c, intake.key, latest.tx);
    if (latest?.state === "failed") return refuse402(c, latest.failureReason ?? "payment_failed");
    if (latest?.state === "settling" && latest.leaseActive) return settlingWait(c, latest.validBefore);
    if (latest?.state === "released") {
      const paid = await paidBySibling(c, intake.key);
      if (paid) return paid;
      if (latest.releaseReason !== "answered_by_other_payment" && Math.floor(c.now() / 1000) < latest.validBefore) {
        return claimAndSettle(c, intake);
      }
      return answerReleasedPastValidity(c, intake.key);
    }
    if (latest?.state === "pending" || latest?.state === "received") {
      if (
        latest.state === "received" &&
        latest.releaseReason === AUTHORIZATION_USED_BEFORE_RECORDED
      ) {
        return json({ error: "payment_already_used", charged: "unknown", detail: USED_BEFORE_RECORDED_DETAIL }, 409);
      }
      if (
        latest.state === "received" &&
        latest.settleCalls === 0 &&
        Math.floor(c.now() / 1000) < latest.validBefore
      ) {
        return claimAndSettle(c, intake);
      }
      return json(
        { error: "pro_grant_pending", charged: "unknown", detail: "Do not pay again. This payment is still being confirmed." },
        202,
      );
    }
    if (latest?.state === "settling" && !latest.leaseActive) {
      // settle_calls > 0 means a settle was already sent. claim() will not take
      // the row, and calling claimAndSettle would read it and call continueRow again.
      if (latest.settleCalls > 0) {
        await c.deps.store.abandonExpired(intake.key, intake.hash).catch((error) => logServerErrorSafe("pro_abandon", error));
        const abandoned = await c.deps.store.get(intake.key);
        if (abandoned && abandoned.state !== "settling") return continueRow(c, intake, abandoned);
        return json(
          { error: "pro_grant_pending", charged: "unknown", detail: "Do not pay again. This payment is still being confirmed." },
          202,
        );
      }
      return claimAndSettle(c, intake);
    }
  }
  return json(
    { error: "pro_grant_pending", charged: "unknown", detail: "Do not pay again. This payment is still being confirmed." },
    202,
  );
}

async function claimAndSettle(c: Ctx, intake: ReturnType<typeof intakeOf>): Promise<NextResponse> {
  const { store } = c.deps;
  c.claimAttempts = (c.claimAttempts ?? 0) + 1;
  if (c.claimAttempts > 2) {
    return withUncharged(c, intake.key, intake, jsonUnknown());
  }
  const token = randomUUID();
  let claimed: Awaited<ReturnType<PaymentStore["claim"]>> = null;
  try {
    claimed = await store.claim(intake.key, intake.hash, token);
  } catch (err) {
    if (isReleasedToSettlingRefused(err)) return releasedResendDeferred(c, Number(intake.auth.validBefore));
    if (isUniqueViolationOf(err, ONE_OPEN_PRO_INDEX)) return anotherPaymentInProgress();
    claimed = null;
  }
  if (!claimed) {
    const row = await store.get(intake.key);
    if (row?.state === "released") {
      if (Math.floor(c.now() / 1000) < row.validBefore) return previousAuthorizationLive(c, row.validBefore);
      return answerReleasedPastValidity(c, intake.key);
    }
    if (row) return continueRow(c, intake, row);
    return withUncharged(
      c,
      intake.key,
      intake,
      await attachChargedFalse(json({ error: "temporarily_unavailable" }, 503, { "Retry-After": "2" }), c.request),
    );
  }
  const yielded = await yieldToRivalPayment(store, intake.key, c.deps.account.id, token, c.now() - c.started);
  if (yielded) return yielded;
  const gateBlock = await openSendGate({
    request: c.request,
    store,
    key: intake.key,
    token,
    accountId: c.deps.account.id,
    started: c.started,
    now: c.now,
    readers: sendReaders(c.deps),
    json,
    attachChargedFalse: (res, detail) => attachChargedFalse(res, c.request, detail),
    answerRow: async () => {
      const row = await store.get(intake.key);
      if (row) return continueRow(c, intake, row);
      return json({ error: "temporarily_unavailable", charged: "unknown" }, 503, { "Retry-After": "2" });
    },
  });
  if (gateBlock) return withUncharged(c, intake.key, intake, gateBlock);
  if (!(await store.markSending(intake.key, token))) {
    const row = await store.get(intake.key);
    if (row) return continueRow(c, intake, row);
    return withUncharged(
      c,
      intake.key,
      intake,
      await attachChargedFalse(json({ error: "temporarily_unavailable" }, 503, { "Retry-After": "2" }), c.request),
    );
  }
  const resourceUrl = `${c.request.nextUrl.origin}${PRO_USDC_PATH}`;
  const outcome = await (c.deps.settlePayment ?? settlePayment)(intake.payment, resourceUrl, fetch, c.req, c.merge);
  const signal = classifyCdpSettle(outcome);
  if (signal.kind === "rejected_pre_record") {
    await store.finishReleased(intake.key, token, signal.reason).catch((e) => logServerErrorSafe("pro_finish", e));
    return refuse402(
      c,
      signal.reason,
      nextStepAfterSettleRefusal(signal.reason, Number(intake.auth.validBefore), Math.floor(c.now() / 1000), true),
      intake,
    );
  }
  if (signal.kind === "unknown") {
    await store.finishPending(intake.key, token, signal.reason ?? "settle_unknown").catch((e) => logServerErrorSafe("pro_finish", e));
    return json({ error: "settlement_unknown", charged: "unknown", detail: SAME_PRO_SIGNATURE_DETAIL }, 503, { "Retry-After": "2" });
  }
  const tx = signal.result.transaction.toLowerCase();
  const paymentResponse = b64json(signal.result);
  try {
    const ledger = await ledgerFor(c, payerOf(signal.result) ?? getAddress(intake.auth.from));
    await store.finishSettled(intake.key, token, { tx, paymentResponse, ledger });
  } catch (err) {
    logServerErrorSafe("pro_record_failed", err);
    return json({ error: "pro_grant_pending", charged: true, tx, detail: PAID_NOT_GRANTED_DETAIL }, 503, { "Retry-After": "2" });
  }
  const res = await tryGrant(c, intake.key, tx);
  if (res.status === 200) {
    res.headers.set("PAYMENT-RESPONSE", paymentResponse);
    res.headers.set("Access-Control-Expose-Headers", EXPOSE);
    res.headers.set("X-Payment-Status", "settled");
  }
  return res;
}

/**
 * この口に記録の無い認可を、facilitator が「使用済み」と言った。払った人が誰かは公開の情報から決められないので、
 * この口座には付けない。自分で settle を送る支払いは、送る前に必ず行がある。
 */
function usedBeforeRecorded(): NextResponse {
  return json({ error: "payment_already_used", charged: "unknown", detail: USED_BEFORE_RECORDED_DETAIL }, 409);
}

/** 新しい署名の前に、口座の終わっていない支払いを終わらせる。この署名を使わない時は、使わなかった印を残す。 */
async function answerNewSignature(c: Ctx, intake: ReturnType<typeof intakeOf>, usable: boolean): Promise<NextResponse | null> {
  const decision = await gateNewProNonce(c);
  if (decision.kind === "clear") return null;
  if (usable) {
    await c.deps.store.recordUnusedPro(
      intake.fresh,
      decision.kind === "hold" ? "held_for_other_payment" : "answered_by_other_payment",
      c.now() - c.started,
    );
  }
  return answerGate(c, decision, true);
}

export async function handleProUsdcSigned(c: Ctx, header: string): Promise<NextResponse> {
  const { account } = c.deps;
  const nowSec = Math.floor(c.now() / 1000);
  let payment: BasePaymentPayload;
  try {
    payment = parsePaymentShape(header, c.req);
  } catch (error) {
    if (!(error instanceof BadPayment)) throw error;
    return refuse402(c, error.reason);
  }
  if (!(await checkSignature(payment))) {
    const signedBy = payment.payload as { signature?: unknown; authorization: { from: string } };
    return refuse402(c, await signatureRefusal(signedBy.authorization, signedBy.signature));
  }
  const intake = intakeOf(c, payment, account.id);
  const existing = await c.deps.store.get(intake.key);
  if (existing) return continueRow(c, intake, existing);
  const clock = paymentClockRefusal(payment, nowSec, PLAN_MIN_VALIDITY_SEC);
  const blocked = await answerNewSignature(c, intake, clock === null);
  if (blocked) return blocked;
  if (clock) return refuse402(c, clock, nextStepFor(clock), intake);
  if (intake.auth.validBefore && Number(intake.auth.validBefore) > nowSec + PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC) {
    return refuse402(c, "valid_before_too_late", null, intake);
  }
  if (Number(intake.auth.validBefore) - Math.max(Number(intake.auth.validAfter), nowSec) > PRO_USDC_MAX_WINDOW_SEC) {
    return refuse402(c, "authorization_window_too_long", null, intake);
  }
  const settleGate = await preflightCardRefusal({
    request: c.request,
    account: c.deps.account,
    readers: sendReaders(c.deps),
    json,
    attachChargedFalse: (res, detail) => attachChargedFalse(res, c.request, detail),
  });
  if (settleGate) {
    const raced = await c.deps.store.get(intake.key);
    if (raced) return continueRow(c, intake, raced);
    return withUncharged(c, intake.key, intake, settleGate);
  }
  const cdpReady = (c.deps.cdpConfigured ?? cdpConfigured)();
  if (!cdpReady) {
    return withUncharged(
      c,
      intake.key,
      intake,
      await attachChargedFalse(json({ error: "facilitator_unconfigured" }, 503), c.request),
    );
  }
  const resourceUrl = `${c.request.nextUrl.origin}${PRO_USDC_PATH}`;
  try {
    const verified = await (c.deps.verifyPayment ?? verifyPayment)(payment, resourceUrl, fetch, c.req, c.merge);
    if (!verified.isValid) {
      const row = await c.deps.store.get(intake.key);
      if (row) return continueRow(c, intake, row);
      if (nonceWasUsed(verified.invalidReason)) return usedBeforeRecorded();
      return refuse402(c, verified.invalidReason ?? "payment_invalid", nextStepFor(verified.invalidReason ?? "payment_invalid"), intake);
    }
  } catch {
    return withUncharged(
      c,
      intake.key,
      intake,
      json({ error: "facilitator_unavailable", charged: "unknown", detail: SAME_PRO_SIGNATURE_DETAIL }, 502, { "Retry-After": "2" }),
    );
  }
  if (c.now() - c.started > PRO_USDC_SETTLE_START_BY_MS) {
    return withUncharged(
      c,
      intake.key,
      intake,
      json({ error: "too_slow_retry", charged: "unknown" }, 503, { "Retry-After": "1" }),
    );
  }
  const inserted = await c.deps.store.insertReceived(intake.fresh).catch(() => false);
  if (!inserted) {
    const row = await c.deps.store.get(intake.key);
    // 自分の行が無いのに入らなかった = 同じ口座の別の署名が、先に開いた行を取った。
    if (!row) {
      const answered = await answerNewSignature(c, intake, true);
      if (answered) return answered;
      await c.deps.store.recordUnusedPro(intake.fresh, "held_for_other_payment", c.now() - c.started);
      return anotherPaymentInProgress();
    }
    if (row.bindingValue !== account.id) return attachChargedFalse(json({ error: "payment_already_used" }, 409), c.request);
    return continueRow(c, intake, row);
  }
  return claimAndSettle(c, intake);
}

export function buildProCtx(request: NextRequest, deps: ProCoreDeps): Ctx {
  const now = deps.clockMs ?? Date.now;
  const started = now();
  return {
    request,
    deps,
    started,
    now,
    req: proUsdcRequirements(),
    merge: { bazaar: false },
  };
}

export function effectiveAccountPlan(account: ProAccount, at: Date = new Date()): string {
  return effectivePlanForKey({
    keyPlan: account.plan,
    proUntil: account.proUntil,
    stripeSubscriptionId: account.stripeSubscriptionId,
    now: at,
  });
}