// ============================================================
// ProKeylessDeps、handleProKeyless、handleProKeylessRecovery を export する。
// 入口: ProKeylessDeps、handleProKeyless、handleProKeylessRecovery。
// ============================================================
import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getAddress, isAddress, verifyMessage, type Hex } from "viem";
import { b64json, checkSignature, parsePaymentHeader, type BasePaymentPayload } from "@/lib/x402/base-usdc";
import { cdpConfigured, payerOf, settlePayment, verifyPayment } from "@/lib/x402/cdp-facilitator";
import { authHash, authorizationKey, type AuthorizationKey, type Eip3009Authorization } from "@/lib/payments/core/identity";
import { applyResolution, type ChainResolver } from "@/lib/payments/core/resolve";
import type { LedgerEntry, PaymentRow, PaymentStore } from "@/lib/payments/core/store";
import { classifyCdpSettle } from "@/lib/payments/core/cdp-port";
import { isOwnOveragePayer } from "@/lib/paid-check/ledger";
import type { OwnWalletContext } from "@/lib/settlements/own-wallets";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import type { KeylessDirectory } from "./pro-keyless-directory";
import { recoveryMessageHash } from "./pro-keyless-directory";
import { proUsdcClientCapNote } from "./pro-usdc-copy";
import {
  PRO_KEYLESS_PATH,
  PRO_KEYLESS_RECOVER_PATH,
  PRO_KEYLESS_RECOVERY_FUTURE_MS,
  PRO_KEYLESS_RECOVERY_MAX_AGE_MS,
  PRO_KEYLESS_RECOVERY_PURPOSE,
  PRO_KEYLESS_ROUTE,
  PRO_KEYLESS_TERMS,
  proKeylessRecoveryMessage,
  proKeylessRequirements,
} from "./pro-keyless-plan";
import {
  PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC,
  PRO_USDC_MAX_WINDOW_SEC,
  PRO_USDC_PERIOD_DAYS,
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
};

type Ctx = {
  request: NextRequest;
  deps: ProKeylessDeps;
  now: () => number;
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
        ` ${proUsdcClientCapNote()}`,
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

async function refuse402(request: NextRequest, reason: string): Promise<NextResponse> {
  const res = payment402(reason);
  const body = await res.clone().json();
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "no-store");
  headers.delete("content-length");
  return NextResponse.json({ ...body, charged: false }, { status: 402, headers });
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

async function respondGranted(
  c: Ctx,
  accountId: string,
  granted: Granted,
  tx: string,
  paymentResponse: string | null,
): Promise<NextResponse> {
  const issued = await c.deps.directory.issueFirstKey(accountId);
  const keyId = issued?.id ?? (await c.deps.directory.activeKeyId(accountId));
  if (!keyId) {
    return json({ error: "pro_grant_pending", charged: true, tx }, 503, { "Retry-After": "2" });
  }
  const firstDelivery = issued !== null;
  const body: Record<string, unknown> = {
    ok: true,
    plan: granted.plan === "scale" ? "scale" : "pro",
    period_end: granted.periodEnd,
    extended: granted.extended,
    tx,
    days: PRO_USDC_PERIOD_DAYS,
    renews: false,
    account_id: accountId,
    key_id: keyId,
    api_key: issued?.key ?? null,
  };
  if (!firstDelivery) {
    body.key_recovery = { url: PRO_KEYLESS_RECOVER_PATH, purpose: PRO_KEYLESS_RECOVERY_PURPOSE };
  }
  const headers: Record<string, string> = {
    "Access-Control-Expose-Headers": EXPOSE,
    "X-Payment-Status": firstDelivery || granted.extended ? "settled" : "already_settled",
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
): Promise<NextResponse> {
  const granted = await c.deps.store.fulfillProGrant(key, new Date(c.now()).toISOString(), PRO_USDC_PERIOD_DAYS);
  if (!granted) return json({ error: "pro_grant_pending", charged: true, tx }, 503, { "Retry-After": "2" });
  return respondGranted(c, accountId, granted, tx, paymentResponse);
}

async function chainDecision(c: Ctx, row: PaymentRow): Promise<NextResponse | null> {
  const resolver = c.deps.resolver;
  if (!resolver) return null;
  const resolved = await resolver.resolve(row);
  if (resolved.kind !== "settled" && resolved.kind !== "failed") return null;
  const payer = getAddress(row.payer);
  await applyResolution(c.deps.store, row, resolved, await ledgerFor(c, payer));
  const latest = await c.deps.store.get(row);
  if (resolved.kind === "failed") return refuse402(c.request, latest?.failureReason ?? resolved.reason);
  if (latest?.state === "settled" && latest.tx) {
    return grantSettled(c, latest.bindingValue, row, latest.tx, latest.paymentResponse);
  }
  return null;
}

function waitUnknown(): NextResponse {
  return json(
    {
      error: "pro_grant_pending",
      charged: "unknown",
      detail: "Do not pay again. Send the same signature to read the result. A new signature is a second payment.",
    },
    202,
  );
}

async function continueRow(c: Ctx, intake: Intake, row: PaymentRow): Promise<NextResponse> {
  if (row.authHash !== intake.hash) {
    return json({ error: "authorization_conflict", charged: false }, 409);
  }
  if (row.state === "settled" && row.tx) {
    return grantSettled(c, row.bindingValue, intake.key, row.tx, row.paymentResponse);
  }
  if (row.state === "failed") return refuse402(c.request, row.failureReason ?? "payment_failed");
  if (row.state === "released") return refuse402(c.request, row.releaseReason ?? "payment_released");
  if (row.state === "settling" && row.leaseActive) return waitUnknown();
  const decided = await chainDecision(c, row);
  if (decided) return decided;
  if (row.settleCalls > 0 || row.state === "pending") return waitUnknown();
  return claimAndSettle(c, intake, row.bindingValue);
}

async function claimAndSettle(c: Ctx, intake: Intake, accountId: string): Promise<NextResponse> {
  const token = randomUUID();
  const claimed = await c.deps.store.claim(intake.key, intake.hash, token);
  if (!claimed) {
    const row = await c.deps.store.get(intake.key);
    if (row) return continueRow(c, intake, row);
    return json({ error: "temporarily_unavailable", charged: false }, 503, { "Retry-After": "2" });
  }
  if (!(await c.deps.store.markSending(intake.key, token))) {
    const row = await c.deps.store.get(intake.key);
    if (row) return continueRow(c, intake, row);
    return json({ error: "temporarily_unavailable", charged: false }, 503, { "Retry-After": "2" });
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
    return refuse402(c.request, signal.reason);
  }
  if (signal.kind === "unknown") {
    await c.deps.store.finishPending(intake.key, token, signal.reason ?? "settle_unknown").catch((error) => logServerErrorSafe("keyless_finish", error));
    return json({ error: "settlement_unknown", charged: "unknown" }, 503, { "Retry-After": "2" });
  }
  const tx = signal.result.transaction.toLowerCase();
  const paymentResponse = b64json(signal.result);
  try {
    const payer = payerOf(signal.result) ?? getAddress(intake.auth.from);
    await c.deps.store.finishSettled(intake.key, token, { tx, paymentResponse, ledger: await ledgerFor(c, payer) });
  } catch (error) {
    logServerErrorSafe("keyless_record_failed", error);
    return json({ error: "pro_grant_pending", charged: true, tx }, 503, { "Retry-After": "2" });
  }
  return grantSettled(c, accountId, intake.key, tx, paymentResponse);
}

export async function handleProKeyless(request: NextRequest, deps: ProKeylessDeps): Promise<NextResponse> {
  const now = deps.nowMs ?? Date.now;
  const c: Ctx = { request, deps, now };
  const header = request.headers.get("PAYMENT-SIGNATURE");
  if (!header) return payment402();

  const nowSec = Math.floor(now() / 1000);
  let payment: BasePaymentPayload;
  try {
    payment = parsePaymentHeader(header, nowSec, proKeylessRequirements());
  } catch (error) {
    const reason = error instanceof Error ? error.message : "payment_invalid";
    return refuse402(request, reason);
  }
  const intake = intakeOf(payment);
  const auth = intake.auth;
  if (Number(auth.validBefore) > nowSec + PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC) {
    return refuse402(request, "valid_before_too_late");
  }
  if (Number(auth.validBefore) - Math.max(Number(auth.validAfter), nowSec) > PRO_USDC_MAX_WINDOW_SEC) {
    return refuse402(request, "authorization_window_too_long");
  }
  if (!(await checkSignature(payment))) return refuse402(request, "signature_does_not_match_from");

  const existing = await deps.store.get(intake.key);
  if (existing) {
    if (existing.product !== "pro_usdc" || existing.bindingKind !== "account") {
      return json({ error: "payment_already_used", charged: false }, 409);
    }
    return continueRow(c, intake, existing);
  }

  if (!(deps.cdpConfigured ?? cdpConfigured)()) {
    return json({ error: "facilitator_unconfigured", charged: false }, 503);
  }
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
      return refuse402(request, verified.invalidReason ?? "payment_invalid");
    }
  } catch {
    return json({ error: "facilitator_unavailable", charged: false }, 502);
  }

  const { accountId } = await deps.directory.ensure(intake.key.payer);
  const open = await deps.store.listOpenProRows(accountId, 1);
  if (open.length > 0) {
    return json(
      {
        error: "previous_authorization_live",
        charged: false,
        detail: "A previous signature for this wallet is still open. Send that signature again, or wait until it expires.",
      },
      202,
    );
  }
  const inserted = await deps.store.insertReceived({
    ...intake.key,
    authHash: intake.hash,
    payTo: proKeylessRequirements().payTo.toLowerCase(),
    asset: proKeylessRequirements().asset.toLowerCase(),
    valueAtomic: PRO_KEYLESS_TERMS.priceAtomic,
    validAfter: Number(auth.validAfter),
    validBefore: Number(auth.validBefore),
    product: "pro_usdc",
    bindingKind: "account",
    bindingValue: accountId,
    apiKeyId: null,
  });
  if (!inserted) {
    const row = await deps.store.get(intake.key);
    if (!row) return json({ error: "temporarily_unavailable", charged: false }, 503, { "Retry-After": "1" });
    return continueRow(c, intake, row);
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
  if (issuedAt !== new Date(issuedAt).toISOString()) return { ok: false, status: 400, error: "invalid_request" };
  const at = Date.parse(issuedAt);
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
  if (!read.ok) return json({ error: read.error }, read.status);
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
  if (!(await deps.directory.hasPaid(accountId))) return json({ error: "pro_not_paid" }, 403);
  const claimed = await deps.directory.claimRecovery({
    messageHash: recoveryMessageHash(message),
    payer,
    purpose: PRO_KEYLESS_RECOVERY_PURPOSE,
    issuedAt,
  });
  if (!claimed) return json({ error: "recovery_signature_reused" }, 409);
  const minted = (await deps.directory.issueFirstKey(accountId)) ?? (await deps.directory.rotateActiveKey(accountId));
  if (!minted) return json({ error: "temporarily_unavailable" }, 503, { "Retry-After": "2" });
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
