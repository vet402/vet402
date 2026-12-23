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
import { EOA_ONLY_NOTE, nextStepFor, nonceWasUsed, signatureRefusal } from "@/lib/x402/next-step";
import { cdpConfigured, payerOf, settlePayment, verifyPayment, type MergeOptions } from "@/lib/x402/cdp-facilitator";
import { signedJson } from "@/lib/signing/response-signature";
import { authHash, authorizationKey, type AuthorizationKey, type Eip3009Authorization } from "@/lib/payments/core/identity";
import { applyResolution, type ChainResolver } from "@/lib/payments/core/resolve";
import type { LedgerEntry, NewAuthorization, PaymentRow, PaymentStore } from "@/lib/payments/core/store";
import { classifyCdpSettle } from "@/lib/payments/core/cdp-port";
import { isOwnOveragePayer } from "@/lib/paid-check/ledger";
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
  STRIPE_PRO_ACTIVE_DETAIL,
  effectivePlanForKey,
  usdcBlockedByStripePro,
} from "./pro-usdc-plan";

export type ProAccount = { id: string; plan: string; stripeSubscriptionId: string | null; proUntil: Date | null };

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
};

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
      detail: `The previous signature is valid until ${until}. Add USDC and send that same signature again to pay. After that time you can pay with a new signature.`,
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
      detail: `The previous signature is valid until ${until}. You cannot start a new payment until then. After that time, pay again.`,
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

/** 前の支払いがチェーンで見つかり、今送られた新しい署名は使わなかったとき。 */
export const NEW_SIGNATURE_NOT_USED = {
  new_signature_charged: false,
  detail: "An earlier payment for this account settled on chain. The new signature was not used.",
} as const;

/** settle の返事が分からない・記録が途中のとき。払い直すと 2 回目の支払いになる。 */
export const SAME_PRO_SIGNATURE_DETAIL =
  "Do not pay again. Send the same PAYMENT-SIGNATURE to read the result, also after it expires. A new signature is a second payment.";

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
        ` ${EOA_ONLY_NOTE} ${proUsdcClientCapNote()}`,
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

async function refuse402(c: Ctx, reason: string): Promise<NextResponse> {
  const res = payment402(c, reason);
  return attachChargedFalse(res, c.request, nextStepFor(reason));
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

function compedPro(account: ProAccount): boolean {
  return account.plan === "pro" && !account.stripeSubscriptionId && !account.proUntil;
}

function refuseStripePro(c: Ctx): Promise<NextResponse> {
  return attachChargedFalse(
    json({ error: "stripe_subscription_active", detail: STRIPE_PRO_ACTIVE_DETAIL }, 409),
    c.request,
  );
}

/** from and nonce only. Does not verify or settle. A header that does not name an authorization is null, so a new payment still gets 409. */
function authorizationIdentity(header: string): { from: string; nonce: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  } catch {
    return null;
  }
  const auth = (parsed as { payload?: { authorization?: { from?: unknown; nonce?: unknown } } } | null)?.payload
    ?.authorization;
  if (!auth || typeof auth.from !== "string" || typeof auth.nonce !== "string") return null;
  if (!/^0x[0-9a-fA-F]{40}$/.test(auth.from) || !/^0x[0-9a-fA-F]{64}$/.test(auth.nonce)) return null;
  return { from: auth.from, nonce: auth.nonce };
}

async function existingProAuthorization(c: Ctx, header: string): Promise<PaymentRow | null> {
  const auth = authorizationIdentity(header);
  if (!auth) return null;
  const row = await c.deps.store.get(authorizationKey(PRO_USDC_NETWORK, auth));
  if (!row || row.product !== "pro_usdc") return null;
  return row;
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
  const granted = await c.deps.store.fulfillProGrant(key, new Date(c.now()).toISOString(), PRO_USDC_PERIOD_DAYS);
  if (!granted) {
    return json({ error: "pro_grant_pending", charged: true, tx, detail: SAME_PRO_SIGNATURE_DETAIL }, 503, { "Retry-After": "2" });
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
  if (account.plan === "scale") return attachChargedFalse(json({ error: "already_on_plan", plan: "scale" }, 409), c.request);
  if (compedPro(account)) return attachChargedFalse(json({ error: "already_on_plan", plan: "pro" }, 409), c.request);
  if (usdcBlockedByStripePro(account)) return refuseStripePro(c);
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
    if (Math.floor(c.now() / 1000) < row.validBefore) return claimAndSettle(c, intake);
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
      if (Math.floor(c.now() / 1000) < latest.validBefore) return claimAndSettle(c, intake);
      return answerReleasedPastValidity(c, intake.key);
    }
    if (latest?.state === "pending" || latest?.state === "received") {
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
  const token = randomUUID();
  let claimed: Awaited<ReturnType<PaymentStore["claim"]>> = null;
  try {
    claimed = await store.claim(intake.key, intake.hash, token);
  } catch (err) {
    if (isReleasedToSettlingRefused(err)) return releasedResendDeferred(c, Number(intake.auth.validBefore));
    claimed = null;
  }
  if (!claimed) {
    const row = await store.get(intake.key);
    if (row?.state === "released") {
      if (Math.floor(c.now() / 1000) < row.validBefore) return previousAuthorizationLive(c, row.validBefore);
      return answerReleasedPastValidity(c, intake.key);
    }
    if (row) return continueRow(c, intake, row);
    return json({ error: "temporarily_unavailable", charged: false }, 503, { "Retry-After": "2" });
  }
  if (!(await store.markSending(intake.key, token))) {
    const row = await store.get(intake.key);
    if (row) return continueRow(c, intake, row);
    return json({ error: "temporarily_unavailable", charged: false }, 503, { "Retry-After": "2" });
  }
  const resourceUrl = `${c.request.nextUrl.origin}${PRO_USDC_PATH}`;
  const outcome = await (c.deps.settlePayment ?? settlePayment)(intake.payment, resourceUrl, fetch, c.req, c.merge);
  const signal = classifyCdpSettle(outcome);
  if (signal.kind === "rejected_pre_record") {
    await store.finishReleased(intake.key, token, signal.reason).catch((e) => logServerErrorSafe("pro_finish", e));
    return refuse402(c, signal.reason);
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
    return json({ error: "pro_grant_pending", charged: true, tx, detail: SAME_PRO_SIGNATURE_DETAIL }, 503, { "Retry-After": "2" });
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
 * この口に記録の無い認可を、facilitator が「使用済み」と言った。誰かがチェーンに出したので、お金は動いたかもしれない。
 * 行を残してチェーンに聞く。着金していれば付与し、決まらなければ cron が読み続ける。新しい支払い条件は出さない。
 */
async function answerUsedNonce(c: Ctx, intake: ReturnType<typeof intakeOf>): Promise<NextResponse> {
  await c.deps.store.insertReceived(intake.fresh).catch(() => false);
  const row = await c.deps.store.get(intake.key);
  if (row && row.bindingValue !== c.deps.account.id) {
    return attachChargedFalse(json({ error: "payment_already_used" }, 409), c.request);
  }
  const latest = row ? ((await resolveRow(c, row).catch(() => null)) ?? row) : null;
  if (latest?.state === "settled" && latest.tx) return tryGrant(c, intake.key, latest.tx);
  if (latest?.state === "failed") return refuse402(c, latest.failureReason ?? "payment_failed");
  return json({ error: "pro_grant_pending", charged: "unknown", detail: SAME_PRO_SIGNATURE_DETAIL }, 202);
}

export async function handleProUsdcSigned(c: Ctx, header: string): Promise<NextResponse> {
  // 409 refuses a new payment only. A row for this authorization is granted or confirmed, including after a Stripe id appears.
  if (usdcBlockedByStripePro(c.deps.account)) {
    const existing = await existingProAuthorization(c, header);
    if (!existing) return refuseStripePro(c);
  }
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
  const blocked = await answerGate(c, await gateNewProNonce(c), true);
  if (blocked) return blocked;
  const clock = paymentClockRefusal(payment, nowSec, PLAN_MIN_VALIDITY_SEC);
  if (clock) return refuse402(c, clock);
  if (intake.auth.validBefore && Number(intake.auth.validBefore) > nowSec + PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC)
    return refuse402(c, "valid_before_too_late");
  if (Number(intake.auth.validBefore) - Math.max(Number(intake.auth.validAfter), nowSec) > PRO_USDC_MAX_WINDOW_SEC)
    return refuse402(c, "authorization_window_too_long");
  if (account.plan === "scale") return attachChargedFalse(json({ error: "already_on_plan", plan: "scale" }, 409), c.request);
  if (compedPro(account)) return attachChargedFalse(json({ error: "already_on_plan", plan: "pro" }, 409), c.request);
  const cdpReady = (c.deps.cdpConfigured ?? cdpConfigured)();
  if (!cdpReady) return json({ error: "facilitator_unconfigured", charged: false }, 503);
  const resourceUrl = `${c.request.nextUrl.origin}${PRO_USDC_PATH}`;
  try {
    const verified = await (c.deps.verifyPayment ?? verifyPayment)(payment, resourceUrl, fetch, c.req, c.merge);
    if (!verified.isValid) {
      const row = await c.deps.store.get(intake.key);
      if (row) return continueRow(c, intake, row);
      if (nonceWasUsed(verified.invalidReason)) return answerUsedNonce(c, intake);
      return refuse402(c, verified.invalidReason ?? "payment_invalid");
    }
  } catch {
    return attachChargedFalse(json({ error: "facilitator_unavailable" }, 502), c.request);
  }
  if (c.now() - c.started > PRO_USDC_SETTLE_START_BY_MS) return json({ error: "too_slow_retry", charged: false }, 503, { "Retry-After": "1" });
  const inserted = await c.deps.store.insertReceived(intake.fresh).catch(() => false);
  if (!inserted) {
    const row = await c.deps.store.get(intake.key);
    if (!row) return json({ error: "temporarily_unavailable", charged: false }, 503, { "Retry-After": "1" });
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