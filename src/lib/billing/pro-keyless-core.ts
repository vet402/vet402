// ============================================================
// ProKeylessDeps、handleProKeyless、handleProKeylessRecovery を export する。
// 入口: ProKeylessDeps、handleProKeyless、handleProKeylessRecovery。
// ============================================================
import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getAddress, isAddress, verifyMessage, type Hex } from "viem";
import {
  BadPayment,
  b64json,
  checkSignature,
  parsePaymentShape,
  paymentClockRefusal,
  type BasePaymentPayload,
} from "@/lib/x402/base-usdc";
import {
  AUTHORIZATION_USED_BEFORE_RECORDED,
  EOA_ONLY_SHORT,
  USED_BEFORE_RECORDED_DETAIL,
  nextStepAfterSettleRefusal,
  nextStepFor,
  nonceWasUsed,
  signatureRefusal,
} from "@/lib/x402/next-step";
import { errorBody } from "@/lib/api/error-body";
import { cdpConfigured, payerOf, settlePayment, verifyPayment } from "@/lib/x402/cdp-facilitator";
import { authHash, authorizationKey, type AuthorizationKey, type Eip3009Authorization } from "@/lib/payments/core/identity";
import { applyResolution, type ChainResolver } from "@/lib/payments/core/resolve";
import type { LedgerEntry, NewAuthorization, PaymentRow, PaymentStore } from "@/lib/payments/core/store";
import { classifyCdpSettle } from "@/lib/payments/core/cdp-port";
import { isOwnOveragePayer } from "@/lib/paid-check/ledger";
import { isUniqueViolationOf } from "@/lib/db/pg-errors";
import type { OwnWalletContext } from "@/lib/settlements/own-wallets";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import type { KeylessDirectory } from "./pro-keyless-directory";
import { KeylessEnsureRefusedError, recoveryMessageHash } from "./pro-keyless-directory";
import { confirmAccountOpenRows, type AccountOpenDecision } from "./pro-open-confirm";
import { proUsdcClientCapNote } from "./pro-usdc-copy";
import {
  PAID_NOT_GRANTED_DETAIL,
  NEW_SIGNATURE_NOT_USED,
  ONE_OPEN_PRO_INDEX,
  anotherPaymentInProgress,
  answerHold,
  isReleasedToSettlingRefused,
  proSiblingGrant,
  releasedResendDeferred,
  rowMovedOn,
  yieldToRivalPayment,
  type ProAccount,
} from "./pro-usdc-core";
import { openSendGate, preflightCardRefusal, type SendGateReaders } from "./pro-send-gate";
import { uncharged } from "./pro-uncharged";
import type { UsdcStripeGuardResult } from "./subscription-guard";
import {
  PRO_KEYLESS_PATH,
  PRO_KEYLESS_RECOVER_PATH,
  PRO_KEYLESS_RECOVERY_FUTURE_MS,
  PRO_KEYLESS_RECOVERY_MAX_AGE_MS,
  PRO_KEYLESS_RECOVERY_PURPOSE,
  PRO_KEYLESS_ROUTE,
  PRO_KEYLESS_TERMS,
  proKeylessRecoveryMessage,
  proKeylessRecoveryTemplate,
  proKeylessRequirements,
} from "./pro-keyless-plan";
import {
  PLAN_MIN_VALIDITY_SEC,
  PRO_USDC_AFTER_SETTLE_MS,
  PRO_USDC_DEADLINE_MS,
  PRO_USDC_MAX_SWEEP_ROWS,
  PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC,
  PRO_USDC_MAX_WINDOW_SEC,
  PRO_USDC_PERIOD_DAYS,
  PRO_USDC_SETTLE_START_BY_MS,
} from "./pro-usdc-plan";

const noStore = { "Cache-Control": "no-store" } as const;
const EXPOSE = "WWW-Authenticate, PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Payment-Status";

export type ProKeylessDeps = {
  store: PaymentStore;
  directory: KeylessDirectory;
  nowMs?: () => number;
  verifyPayment?: typeof verifyPayment;
  settlePayment?: typeof settlePayment;
  cdpConfigured?: () => boolean;
  isOwnWallet?: (payer: string) => Promise<boolean>;
  /** 自社の財布の一覧。省くと台帳を書くときに loadOwnWalletContext で読む（null を入れると一覧は空になる）。 */
  ownWalletContext?: OwnWalletContext | null;
  /** settle の結果が DB に残る前に応答が落ちたとき、チェーンを読む。無ければ再 settle はしない。 */
  resolver?: ChainResolver | null;
  /** Stripe の側を確かめるのに要る。必須にして、渡し忘れたまま引き落とす道を型でも止める。 */
  loadAccount: (accountId: string) => Promise<ProAccount | null>;
  stripeLivingCheck: (account: ProAccount) => Promise<UsdcStripeGuardResult>;
  expireStripeCheckouts: (customerId: string) => Promise<void>;
};

type Ctx = {
  request: NextRequest;
  deps: ProKeylessDeps;
  now: () => number;
  started: number;
  claimAttempts?: number;
};

function sendReaders(deps: ProKeylessDeps): SendGateReaders {
  return {
    loadAccount: deps.loadAccount,
    expireStripeCheckouts: deps.expireStripeCheckouts,
    stripeLivingCheck: deps.stripeLivingCheck,
  };
}

/** チェーンを 1 行読むのに残しておく時間と、1 行に使ってよい時間（鍵つき Pro と同じ）。 */
const MIN_RESOLVE_MS = 3_000;
const ROW_BUDGET_MS = 15_000;

/** 鍵の取り戻し方。払った後の答えには必ず付ける。この欄だけを読んで署名まで作れる形にする。 */
const KEY_RECOVERY = {
  url: PRO_KEYLESS_RECOVER_PATH,
  purpose: PRO_KEYLESS_RECOVERY_PURPOSE,
  method: "POST",
  sign: "personal_sign (EIP-191) with the wallet that paid",
  message: proKeylessRecoveryTemplate(),
  body: ["payer", "issued_at", "nonce", "signature"],
} as const;

/** 鍵を出さない理由と、次の手。 */
const KEY_NOT_PRINTED_DETAIL =
  "This payment is recorded. No API key is printed here, because a payment signature can be read on chain by anyone once it settles. If you do not have the key, sign the key_recovery message with the paying wallet and POST it to key_recovery.url. That returns a new key and stops the earlier one.";

/** 払ったかもしれない人に言う次の手。新しい支払い条件は一緒に出さない。 */
const SAME_SIGNATURE_DETAIL =
  "Do not pay again. Send the same PAYMENT-SIGNATURE to read the result, also after it expires. A new signature is a second payment. If the payment settled and you did not get the API key, sign the key_recovery message with the paying wallet and POST it to key_recovery.url.";

/** 別の支払いの結果を返した時。鍵の取り戻し方も続けて言う。 */
const SIGNATURE_NOT_USED = {
  ...NEW_SIGNATURE_NOT_USED,
  detail: `${NEW_SIGNATURE_NOT_USED.detail} ${KEY_NOT_PRINTED_DETAIL}`,
};

type Intake = {
  payment: BasePaymentPayload;
  auth: Eip3009Authorization;
  key: AuthorizationKey;
  hash: string;
};

function json(body: unknown, status: number, headers: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, { status, headers: { ...noStore, ...headers } });
}

function challenge(error?: string) {
  return {
    x402Version: PRO_KEYLESS_TERMS.x402Version,
    ...(error ? { error } : {}),
    resource: {
      url: `https://vet402.com${PRO_KEYLESS_PATH}`,
      description:
        "30 days of vet402 Pro for the wallet that pays. No API key. 49 USDC on Base (eip155:8453), scheme exact, no automatic renewal." +
        ` ${EOA_ONLY_SHORT} ${proUsdcClientCapNote()}`,
      mimeType: "application/json",
      serviceName: "vet402 Pro",
    },
    accepts: [proKeylessRequirements()],
  };
}

function payment402(error?: string): NextResponse {
  const body = challenge(error);
  return json(body, 402, { "Access-Control-Expose-Headers": EXPOSE, "PAYMENT-REQUIRED": b64json(body) });
}

async function attachChargedFalse(res: Response, detail: string | null = null): Promise<NextResponse> {
  const body = await res.clone().json().catch(() => ({}));
  const merged = { ...(typeof body === "object" && body !== null ? body : {}), charged: false, ...(detail ? { detail } : {}) };
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "no-store");
  headers.delete("content-length");
  return NextResponse.json(merged, { status: res.status, headers });
}

async function refuse402(request: NextRequest, reason: string, detail: string | null = nextStepFor(reason)): Promise<NextResponse> {
  return attachChargedFalse(payment402(reason), detail);
}

function resourceUrl(request: NextRequest): string {
  return `${request.nextUrl.origin}${PRO_KEYLESS_PATH}`;
}

async function ledgerFor(c: Ctx, payer: string): Promise<LedgerEntry> {
  const isOwn = c.deps.isOwnWallet
    ? await c.deps.isOwnWallet(payer)
    : await isOwnOveragePayer({ network: PRO_KEYLESS_TERMS.network, payer }, c.deps.ownWalletContext);
  return { rail: "x402", payer, route: PRO_KEYLESS_ROUTE, isOwnWallet: isOwn };
}

function intakeOf(payment: BasePaymentPayload): Intake {
  const auth = (payment.payload as { authorization: Eip3009Authorization }).authorization;
  const key = authorizationKey(PRO_KEYLESS_TERMS.network, auth);
  return { payment, auth, key, hash: authHash(auth) };
}

type Granted = { periodEnd: string | null; extended: boolean; plan: string };

/** 払いは記録したが、30 日の付与がまだ書けていない。 */
function grantPending(tx: string): NextResponse {
  return json(
    { error: "pro_grant_pending", charged: true, tx, detail: PAID_NOT_GRANTED_DETAIL, key_recovery: KEY_RECOVERY },
    503,
    { "Retry-After": "2" },
  );
}

/**
 * 鍵の平文を出すのは、自分で settle を送ったその要求の答えだけ（ownSettle）。
 *
 * 送金が済んだ認可は、from・value・期限・nonce・署名が全部チェーンの calldata に載る。同じ PAYMENT-SIGNATURE は誰でも
 * 組み直せるので、再送・回復・別の署名の答えでは、期限の前でも、送り主が払った本人だとは言えない（2026-12-23 独立点検 高1）。
 * 本人には recover で渡す。recover の署名は時刻と nonce を入れた別の本文で、チェーンには載らない。
 *
 * settle を送る権利を他人が先に取ることは無い。署名が公開されるのは、この口が settle を送った後だけだから:
 *  - 送った後の行は settling（リースつき）・pending・settled で、再送が settle を送り直すことは無い。
 *  - released に戻るのは、facilitator が放送の前に断った時だけ（classifyCdpSettle）。その署名は公開されていない。
 *  - 放送されて失敗した取引（nonce は未使用のまま公開される）は pending になり、再送はチェーンを読むだけ。
 *  - 記録の無い使用済みの署名は answerUsedNonce に行き、settle を送らない。
 */
async function respondGranted(
  c: Ctx,
  accountId: string,
  granted: Granted,
  tx: string,
  paymentResponse: string | null,
  opts: { ownSettle?: boolean; extra?: Record<string, unknown> } = {},
): Promise<NextResponse> {
  // 払いと付与は済んでいる。鍵が作れなかった時も、その結果と鍵の取り戻し方を返す。
  const issued = opts.ownSettle
    ? await c.deps.directory.issueFirstKey(accountId).catch((error) => {
        logServerErrorSafe("pro_keyless_first_key_failed", error);
        return null;
      })
    : null;
  const body: Record<string, unknown> = {
    ok: true,
    plan: granted.plan === "scale" ? "scale" : "pro",
    period_end: granted.periodEnd,
    extended: granted.extended,
    tx,
    days: PRO_USDC_PERIOD_DAYS,
    renews: false,
    // 内部の id は、鍵を渡す答えにだけ付ける。それ以外の答えは、公開の取引から誰でも取れる。
    ...(issued ? { account_id: accountId, key_id: issued.id } : {}),
    api_key: issued?.key ?? null,
    ...(issued ? {} : { detail: KEY_NOT_PRINTED_DETAIL, key_recovery: KEY_RECOVERY }),
    ...opts.extra,
  };
  const headers: Record<string, string> = {
    "Access-Control-Expose-Headers": EXPOSE,
    "X-Payment-Status": issued || granted.extended ? "settled" : "already_settled",
  };
  if (paymentResponse) headers["PAYMENT-RESPONSE"] = paymentResponse;
  return json(body, 200, headers);
}

async function grantSettled(
  c: Ctx,
  accountId: string,
  key: AuthorizationKey,
  tx: string,
  paymentResponse: string | null,
  ownSettle = false,
): Promise<NextResponse> {
  const granted = await c.deps.store.fulfillProGrant(key, new Date(c.now()).toISOString(), PRO_USDC_PERIOD_DAYS).catch((error) => {
    logServerErrorSafe("pro_keyless_grant_failed", error);
    return null;
  });
  if (!granted) return grantPending(tx);
  return respondGranted(c, accountId, granted, tx, paymentResponse, { ownSettle });
}

async function chainDecision(c: Ctx, row: PaymentRow): Promise<NextResponse | null> {
  const resolver = c.deps.resolver;
  if (!resolver) return null;
  const resolved = await resolver.resolve(row);
  if (resolved.kind !== "settled" && resolved.kind !== "failed") return null;
  const payer = getAddress(row.payer);
  await applyResolution(c.deps.store, row, resolved, await ledgerFor(c, payer));
  const latest = await c.deps.store.get(row);
  if (latest?.state === "settled" && latest.tx) {
    return grantSettled(c, latest.bindingValue, latest, latest.tx, latest.paymentResponse);
  }
  if (latest?.state === "failed") return refuse402(c.request, latest.failureReason ?? "payment_failed");
  return null;
}

function waitUnknown(): NextResponse {
  return json(
    { error: "pro_grant_pending", charged: "unknown", detail: SAME_SIGNATURE_DETAIL, key_recovery: KEY_RECOVERY },
    202,
    { "Retry-After": "2" },
  );
}

function jsonUnknownKeyless(): NextResponse {
  return json(
    { error: "temporarily_unavailable", charged: "unknown", detail: SAME_SIGNATURE_DETAIL, key_recovery: KEY_RECOVERY },
    503,
    { "Retry-After": "2" },
  );
}

/** 新しい署名を settle する前に、その口座の終わっていない支払いをチェーンで終わらせる（鍵つき Pro と同じ関所）。 */
async function openRowsDecision(c: Ctx, accountId: string): Promise<AccountOpenDecision> {
  return confirmAccountOpenRows({
    store: c.deps.store,
    resolver: c.deps.resolver ?? null,
    accountId,
    ledgerFor: (row) => ledgerFor(c, getAddress(row.payer)),
    nowMs: c.now(),
    rowBudgetMs: () => Math.min(PRO_USDC_DEADLINE_MS - (c.now() - c.started) - PRO_USDC_AFTER_SETTLE_MS, ROW_BUDGET_MS),
    minResolveMs: MIN_RESOLVE_MS,
    maxRows: PRO_USDC_MAX_SWEEP_ROWS,
  });
}

/**
 * clear なら null。前の支払いの結果か待ちを返し、今の署名は settle しない。
 * newSignature: 期限の内で、まだ受けていない署名。使わなかった印を残す。
 */
async function answerOpenRows(c: Ctx, accountId: string, newSignature: Intake | null): Promise<NextResponse | null> {
  const decision = await openRowsDecision(c, accountId);
  if (decision.kind === "clear") return null;
  if (newSignature) {
    await c.deps.store.recordUnusedPro(
      freshRow(newSignature, accountId),
      decision.kind === "hold" ? "held_for_other_payment" : "answered_by_other_payment",
      c.now() - c.started,
    );
  }
  if (decision.kind === "hold") {
    const held = answerHold(c, decision.hold);
    const body = (await held.json()) as Record<string, unknown>;
    return json({ ...body, key_recovery: KEY_RECOVERY }, held.status, { "Retry-After": held.headers.get("Retry-After") ?? "2" });
  }
  const granted: Granted =
    decision.kind === "granted" ? decision : { periodEnd: null, extended: false, plan: "pro" };
  return respondGranted(c, accountId, granted, decision.tx, null, newSignature ? { extra: SIGNATURE_NOT_USED } : {});
}

async function continueRow(c: Ctx, intake: Intake, row: PaymentRow): Promise<NextResponse> {
  if (row.product !== "pro_usdc" || row.bindingKind !== "account") {
    return json({ error: "payment_already_used", charged: "unknown" }, 409);
  }
  if (row.authHash !== intake.hash) {
    return json({ error: "authorization_conflict", charged: false }, 409);
  }
  // 鍵つきの口で受けた支払い。口座は財布でなく鍵の持ち主なので、公開の取引から組み直した署名には何も答えない。
  if (row.apiKeyId !== null || row.bindingValue !== (await c.deps.directory.accountIdForPayer(row.payer))) {
    return json(
      {
        error: "payment_already_used",
        charged: "unknown",
        detail: "This signature was first sent with an API key. This request took no payment. Read the result at POST /api/v1/billing/pro/usdc with that key. Do not pay again.",
      },
      409,
    );
  }
  if (row.state === "settled" && row.tx) {
    return grantSettled(c, row.bindingValue, row, row.tx, row.paymentResponse);
  }
  if (row.state === "failed") return refuse402(c.request, row.failureReason ?? "payment_failed");
  const live = Math.floor(c.now() / 1000) < row.validBefore;
  if (row.state === "released") {
    // この署名を断ってから、同じ財布の別の署名が払われていれば、その結果を返す。この署名では引かない。
    const paid = await proSiblingGrant(c.deps.store, intake.key, row.bindingValue, c.now());
    if (paid) return respondGranted(c, row.bindingValue, paid, paid.tx, null, { extra: SIGNATURE_NOT_USED });
    if (row.releaseReason === "held_for_other_payment") {
      const other = await answerOpenRows(c, row.bindingValue, null);
      if (other) return other;
    }
    // 残高不足などで settle の前に断られた署名。入金してから同じ署名を送れば、期限の前なら払える（低2）。
    if (row.releaseReason !== "answered_by_other_payment" && live) return claimAndSettle(c, intake, row.bindingValue);
    // 期限の後は settle しない。ほかの誰かがチェーンに出していれば払われているので、先に読む。
    return (await answerOpenRows(c, row.bindingValue, null)) ?? refuse402(c.request, await failureOf(c, intake.key));
  }
  if (row.state === "settling" && row.leaseActive) return waitUnknown();
  const decided = await chainDecision(c, row);
  if (decided) return decided;
  if (
    row.state === "received" &&
    row.settleCalls === 0 &&
    row.releaseReason === AUTHORIZATION_USED_BEFORE_RECORDED
  ) {
    return json({ error: "payment_already_used", charged: "unknown", detail: USED_BEFORE_RECORDED_DETAIL }, 409);
  }
  if (row.settleCalls > 0 || row.state === "pending" || !live) return waitUnknown();
  return claimAndSettle(c, intake, row.bindingValue);
}

async function failureOf(c: Ctx, key: AuthorizationKey): Promise<string> {
  const row = await c.deps.store.get(key);
  return row?.failureReason ?? row?.releaseReason ?? "payment_released";
}

async function withUnchargedKeyless(c: Ctx, intake: Intake, res: NextResponse): Promise<NextResponse> {
  return uncharged({
    store: c.deps.store,
    key: intake.key,
    response: res,
    jsonUnknown: () => jsonUnknownKeyless(),
    continueRow: (row) => continueRow(c, intake, row),
  });
}

/** nonce が分かった後に断る 402。答える直前に行を読み直す（設計 D）。 */
async function refuseUnsent(c: Ctx, intake: Intake, reason: string, detail: string | null = nextStepFor(reason)): Promise<NextResponse> {
  return withUnchargedKeyless(c, intake, await refuse402(c.request, reason, detail));
}

/** 送る権利を取れず、行も released のまま。同じ署名のもう一方が次に取りうるので、「課金していない」とは言わない。 */
async function tryAgain(c: Ctx, intake: Intake): Promise<NextResponse> {
  const row = await c.deps.store.get(intake.key).catch(() => null);
  return rowMovedOn(row) ? continueRow(c, intake, row) : jsonUnknownKeyless();
}

async function claimAndSettle(c: Ctx, intake: Intake, accountId: string): Promise<NextResponse> {
  c.claimAttempts = (c.claimAttempts ?? 0) + 1;
  if (c.claimAttempts > 2) {
    return tryAgain(c, intake);
  }
  const token = randomUUID();
  const validBefore = Number(intake.auth.validBefore);
  let claimed: PaymentRow | null;
  try {
    claimed = await c.deps.store.claim(intake.key, intake.hash, token);
  } catch (error) {
    if (isReleasedToSettlingRefused(error)) return releasedResendDeferred(c, validBefore);
    if (isUniqueViolationOf(error, ONE_OPEN_PRO_INDEX)) return anotherPaymentInProgress();
    throw error;
  }
  if (!claimed) {
    const row = await c.deps.store.get(intake.key);
    if (row && row.state !== "released") return continueRow(c, intake, row);
    return tryAgain(c, intake);
  }
  const yielded = await yieldToRivalPayment(c.deps.store, intake.key, accountId, token, c.now() - c.started);
  if (yielded) return yielded;
  const gateBlock = await openSendGate({
    request: c.request,
    store: c.deps.store,
    key: intake.key,
    token,
    accountId,
    started: c.started,
    now: c.now,
    readers: sendReaders(c.deps),
    json,
    attachChargedFalse,
    answerRow: async () => {
      const row = await c.deps.store.get(intake.key);
      if (row && row.state !== "released") return continueRow(c, intake, row);
      return tryAgain(c, intake);
    },
  });
  if (gateBlock) return withUnchargedKeyless(c, intake, gateBlock);
  if (!(await c.deps.store.markSending(intake.key, token))) {
    const row = await c.deps.store.get(intake.key);
    if (row && row.state !== "released") return continueRow(c, intake, row);
    return tryAgain(c, intake);
  }
  const outcome = await (c.deps.settlePayment ?? settlePayment)(
    intake.payment,
    resourceUrl(c.request),
    fetch,
    proKeylessRequirements(),
    { bazaar: false },
  );
  const signal = classifyCdpSettle(outcome);
  if (signal.kind === "rejected_pre_record") {
    await c.deps.store.finishReleased(intake.key, token, signal.reason).catch((error) => logServerErrorSafe("keyless_finish", error));
    return refuseUnsent(c, intake, signal.reason, nextStepAfterSettleRefusal(signal.reason, validBefore, Math.floor(c.now() / 1000), true));
  }
  if (signal.kind === "unknown") {
    await c.deps.store.finishPending(intake.key, token, signal.reason ?? "settle_unknown").catch((error) => logServerErrorSafe("keyless_finish", error));
    return json(
      { error: "settlement_unknown", charged: "unknown", detail: SAME_SIGNATURE_DETAIL, key_recovery: KEY_RECOVERY },
      503,
      { "Retry-After": "2" },
    );
  }
  const tx = signal.result.transaction.toLowerCase();
  const paymentResponse = b64json(signal.result);
  try {
    const payer = payerOf(signal.result) ?? getAddress(intake.auth.from);
    await c.deps.store.finishSettled(intake.key, token, { tx, paymentResponse, ledger: await ledgerFor(c, payer) });
  } catch (error) {
    logServerErrorSafe("keyless_record_failed", error);
    return grantPending(tx);
  }
  return grantSettled(c, accountId, intake.key, tx, paymentResponse, true);
}

function freshRow(intake: Intake, accountId: string): NewAuthorization {
  const terms = proKeylessRequirements();
  return {
    ...intake.key,
    authHash: intake.hash,
    payTo: terms.payTo.toLowerCase(),
    asset: terms.asset.toLowerCase(),
    valueAtomic: PRO_KEYLESS_TERMS.priceAtomic,
    validAfter: Number(intake.auth.validAfter),
    validBefore: Number(intake.auth.validBefore),
    product: "pro_usdc",
    bindingKind: "account",
    bindingValue: accountId,
    apiKeyId: null,
  };
}

/**
 * 記録に無い認可を、facilitator が「使用済み」と言った。誰かがチェーンに出したので、49 USDC は動いたかもしれない。
 * 行を残してチェーンに聞く。着金していれば付与し、決まらなければ cron が読み続ける。新しい支払い条件は出さない。
 */
async function answerUsedNonce(c: Ctx, intake: Intake, accountId: string): Promise<NextResponse> {
  await c.deps.store.insertReceived({
    ...freshRow(intake, accountId),
    releaseReason: AUTHORIZATION_USED_BEFORE_RECORDED,
  });
  const row = await c.deps.store.get(intake.key);
  return (row && (await chainDecision(c, row))) || waitUnknown();
}

export async function handleProKeyless(request: NextRequest, deps: ProKeylessDeps): Promise<NextResponse> {
  const now = deps.nowMs ?? Date.now;
  const c: Ctx = { request, deps, now, started: now() };
  const header = request.headers.get("PAYMENT-SIGNATURE");
  if (!header) return payment402();

  let payment: BasePaymentPayload;
  try {
    payment = parsePaymentShape(header, proKeylessRequirements());
  } catch (error) {
    return refuse402(request, error instanceof BadPayment ? error.reason : "payment_invalid");
  }
  if (!(await checkSignature(payment))) {
    const signedBy = payment.payload as { signature?: unknown; authorization: { from: string } };
    return refuse402(request, await signatureRefusal(signedBy.authorization, signedBy.signature));
  }

  // 期限の検査より先に、もう受けた署名かを読む。払い終えた人に新しい支払い条件だけを返すと、二重に払わせる（2026-12-23 高1）。
  const intake = intakeOf(payment);
  const auth = intake.auth;
  const existing = await deps.store.get(intake.key);
  if (existing) return continueRow(c, intake, existing);

  const nowSec = Math.floor(now() / 1000);
  const clock = paymentClockRefusal(payment, nowSec, PLAN_MIN_VALIDITY_SEC);
  // 同じ財布の終わっていない支払いを先に終わらせる。期限切れの署名でも、前の支払いの結果は返す。
  const known = await deps.directory.accountIdForPayer(intake.key.payer);
  if (known) {
    const earlier = await answerOpenRows(c, known, clock === null ? intake : null);
    if (earlier) return earlier;
  }

  if (clock) return refuseUnsent(c, intake, clock);
  if (Number(auth.validBefore) > nowSec + PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC) {
    return refuseUnsent(c, intake, "valid_before_too_late");
  }
  if (Number(auth.validBefore) - Math.max(Number(auth.validAfter), nowSec) > PRO_USDC_MAX_WINDOW_SEC) {
    return refuseUnsent(c, intake, "authorization_window_too_long");
  }

  if (!(deps.cdpConfigured ?? cdpConfigured)()) {
    return withUnchargedKeyless(c, intake, await attachChargedFalse(json({ error: "facilitator_unconfigured" }, 503)));
  }
  let usedNonce = false;
  try {
    const verified = await (deps.verifyPayment ?? verifyPayment)(
      payment,
      resourceUrl(request),
      fetch,
      proKeylessRequirements(),
      { bazaar: false },
    );
    if (!verified.isValid) {
      const raced = await deps.store.get(intake.key);
      if (raced) return continueRow(c, intake, raced);
      if (!nonceWasUsed(verified.invalidReason)) return refuseUnsent(c, intake, verified.invalidReason ?? "payment_invalid");
      usedNonce = true;
    }
  } catch {
    return withUnchargedKeyless(
      c,
      intake,
      json(
        { error: "facilitator_unavailable", charged: "unknown", detail: SAME_SIGNATURE_DETAIL, key_recovery: KEY_RECOVERY },
        502,
        { "Retry-After": "2" },
      ),
    );
  }
  // もう使われた署名は断らない。お金が動いたかもしれないので、下で鎖の答えを返す。
  if (!usedNonce && known) {
    const account = await deps.loadAccount(known);
    if (account) {
      const stripeGate = await preflightCardRefusal({
        request: c.request,
        account,
        readers: sendReaders(deps),
        json,
        attachChargedFalse,
      });
      if (stripeGate) {
        const raced = await deps.store.get(intake.key);
        if (raced) return continueRow(c, intake, raced);
        return withUnchargedKeyless(c, intake, stripeGate);
      }
    }
  }
  if (!usedNonce && now() - c.started > PRO_USDC_SETTLE_START_BY_MS) {
    return withUnchargedKeyless(c, intake, json({ error: "too_slow_retry", charged: "unknown" }, 503, { "Retry-After": "1" }));
  }

  let accountId: string;
  try {
    ({ accountId } = await deps.directory.ensure(intake.key.payer));
  } catch (error) {
    if (error instanceof KeylessEnsureRefusedError) {
      if (usedNonce) return jsonUnknownKeyless();
      return withUnchargedKeyless(c, intake, await attachChargedFalse(json(
        errorBody({
          error: "invalid_request",
          message: "This wallet cannot be linked to a Pro account automatically. vet402 did not submit this payment. Do not send it again. Write to support@vet402.com.",
        }),
        400,
        { "X-Payment-Status": "refused" },
      )));
    }
    throw error;
  }
  if (usedNonce) return answerUsedNonce(c, intake, accountId);
  if (!(await deps.store.insertReceived(freshRow(intake, accountId)))) {
    const row = await deps.store.get(intake.key);
    if (row) return continueRow(c, intake, row);
    const answered = await answerOpenRows(c, accountId, intake);
    if (answered) return answered;
    // 相手の支払いが、入れられなかった直後に済んだ。印だけ残し、再送でその結果を返す。
    await deps.store.recordUnusedPro(freshRow(intake, accountId), "held_for_other_payment", c.now() - c.started);
    return anotherPaymentInProgress();
  }
  return claimAndSettle(c, intake, accountId);
}

type RecoveryBody = { payer: string; issuedAt: string; nonce: string; signature: Hex };

function readRecovery(body: unknown, nowMs: number): { ok: true; value: RecoveryBody } | { ok: false; status: number; error: string } {
  if (!body || typeof body !== "object") return { ok: false, status: 400, error: "invalid_request" };
  const raw = body as Record<string, unknown>;
  const payer = typeof raw.payer === "string" ? raw.payer.toLowerCase() : "";
  const issuedAt = typeof raw.issued_at === "string" ? raw.issued_at : "";
  const nonce = typeof raw.nonce === "string" ? raw.nonce.toLowerCase() : "";
  const signature = typeof raw.signature === "string" ? raw.signature : "";
  if (!isAddress(payer) || !/^0x[0-9a-f]{64}$/.test(nonce) || !/^0x[0-9a-fA-F]+$/.test(signature)) {
    return { ok: false, status: 400, error: "invalid_request" };
  }
  const at = Date.parse(issuedAt);
  if (!Number.isFinite(at) || issuedAt !== new Date(at).toISOString()) return { ok: false, status: 400, error: "invalid_request" };
  if (at - nowMs > PRO_KEYLESS_RECOVERY_FUTURE_MS) return { ok: false, status: 401, error: "recovery_signature_expired" };
  if (nowMs - at > PRO_KEYLESS_RECOVERY_MAX_AGE_MS) return { ok: false, status: 401, error: "recovery_signature_expired" };
  return { ok: true, value: { payer, issuedAt, nonce, signature: signature as Hex } };
}

export async function handleProKeylessRecovery(request: NextRequest, deps: ProKeylessDeps): Promise<NextResponse> {
  const nowMs = (deps.nowMs ?? Date.now)();
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    return json({ error: "invalid_request" }, 400);
  }
  const read = readRecovery(parsed, nowMs);
  if (!read.ok) {
    const detail =
      read.error === "recovery_signature_expired"
        ? "issued_at must be within 10 minutes of the server time. Set the clock of the signing device to the current time and sign a new message."
        : undefined;
    return json({ error: read.error, ...(detail ? { detail, server_time: new Date(nowMs).toISOString() } : {}) }, read.status);
  }
  const { payer, issuedAt, nonce, signature } = read.value;
  const message = proKeylessRecoveryMessage({ payer, issuedAt, nonce });
  let signed = false;
  try {
    signed = await verifyMessage({ address: getAddress(payer), message, signature });
  } catch {
    signed = false;
  }
  if (!signed) return json({ error: "recovery_signature_invalid" }, 401);
  const accountId = await deps.directory.accountIdForPayer(payer);
  if (!accountId) return json({ error: "keyless_account_not_found" }, 404);
  // 払ったのに記帳がまだの人（応答を失った・facilitator が時間切れ）は、cron を待たずにここでチェーンを読んで付与する。
  // 取り戻しの署名はまだ使わない。決まらない時に、同じ署名でもう一度聞けるようにする。
  const c: Ctx = { request, deps, now: deps.nowMs ?? Date.now, started: nowMs };
  await deps.store.fulfillOutstandingProGrants(accountId, new Date(nowMs).toISOString(), PRO_USDC_PERIOD_DAYS);
  if (!(await deps.directory.hasPaid(accountId))) {
    const decision = await openRowsDecision(c, accountId);
    // previous_authorization_live は settle の前に断った署名（残高不足など）。まだ払われていない。
    if (decision.kind === "hold" && decision.hold.shape !== "previous_authorization_live") {
      return json(
        {
          error: "pro_grant_pending",
          charged: "unknown",
          detail: "A payment from this wallet is not confirmed on chain yet. Do not pay again. Send this same recovery message again after Retry-After, or a new one after 10 minutes.",
        },
        202,
        { "Retry-After": "30" },
      );
    }
    if (!(await deps.directory.hasPaid(accountId))) return json({ error: "pro_not_paid" }, 403);
  }
  const claimed = await deps.directory.claimRecovery({
    messageHash: recoveryMessageHash(message),
    payer,
    purpose: PRO_KEYLESS_RECOVERY_PURPOSE,
    issuedAt,
  });
  if (!claimed) {
    return json(
      {
        error: "recovery_signature_reused",
        detail:
          "This recovery signature was already used. Sign key_recovery.message from the wallet that paid, with a new nonce, and POST the same JSON to this URL again.",
      },
      409,
    );
  }
  const minted = await deps.directory.replaceKey(accountId);
  if (!minted) {
    return json(
      {
        error: "temporarily_unavailable",
        detail: "No new key was made. This signature is used up: sign key_recovery.message with a new nonce and try again.",
      },
      503,
      { "Retry-After": "2" },
    );
  }
  return json(
    {
      ok: true,
      account_id: accountId,
      key_id: minted.id,
      api_key: minted.key,
      purpose: PRO_KEYLESS_RECOVERY_PURPOSE,
    },
    200,
  );
}
