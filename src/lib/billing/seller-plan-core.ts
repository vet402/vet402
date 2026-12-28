// ============================================================
// 売り手枠の入口。402、settle、同じ署名の再送、失われた応答の読み直し。
// 入口: handleSellerPlan。呼び手: seller-plan-handler と tests/seller-plan.test.ts。
// 注意: 段は 402 の時点で決め、検証ではその時の段を使わない。段未満は settle しない。
// 受取を数えられない host には安い額を出さない。
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import { getAddress } from "viem";

import { BadPayment, b64json, checkSignature, parsePaymentHeader, readableAddress, type BasePaymentPayload } from "@/lib/x402/base-usdc";
import {
  AUTHORIZATION_USED_BEFORE_RECORDED as USED_BEFORE_RECORDED,
  EOA_ONLY_SHORT,
  FACILITATOR_UNAVAILABLE_DETAIL,
  FACILITATOR_UNAVAILABLE_SIGN_AGAIN_DETAIL,
  USED_BEFORE_RECORDED_DETAIL,
  nextStepAfterSettleRefusal,
  nextStepFor,
  nonceWasUsed,
  signatureRefusal,
} from "@/lib/x402/next-step";
import { cdpConfigured, settlePayment, verifyPayment, type SettleOutcome, type VerifyResult } from "@/lib/x402/cdp-facilitator";
import { authHash, authorizationKey, type AuthorizationKey, type Eip3009Authorization } from "@/lib/payments/core/identity";
import { classifyCdpSettle } from "@/lib/payments/core/cdp-port";
import type { ChainAuthorization, ChainResolver } from "@/lib/payments/core/resolve";
import { isOwnOveragePayer } from "@/lib/paid-check/ledger";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { parseSellerHostParam } from "@/lib/sellers/host";
import { errorBody } from "@/lib/api/error-body";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, type IpRateLimitResult } from "@/lib/api/ip-rate-limit";
import { MAX_PER_PURCHASE_UNITS } from "@/lib/observatory/x402-payer";
import { recordSellerPlanFunnelStep } from "@/lib/site-events";

import { PAID_NOT_GRANTED_DETAIL } from "./pro-usdc-core";
import { PLAN_MIN_VALIDITY_SEC, PRO_USDC_CONFIRM_SEC, PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC, PRO_USDC_MAX_WINDOW_SEC } from "./pro-usdc-plan";
import { confirmSellerPlanChallenge, issueSellerPlanChallenge, sellerPlanSafeFetch, sellerPlanTokenHash } from "./seller-plan-proof";
import { sellerPlanClientCapNote } from "./seller-plan-copy";
import type { SellerAuthRow, SellerPlanStore } from "./seller-plan-store";
import { sellerPlanBracketLabel } from "@/lib/sellers/seller-plan-labels";
import { isSellerPlanPrice, normalizeReceiptAtomic, sellerPlanTierForReceipt, sellerPlanUsdFromAtomic, type SellerPlanTierName } from "./seller-plan-tiers";
import {
  SELLER_PLAN_NETWORK,
  SELLER_PLAN_PATH,
  SELLER_PLAN_PERIOD_DAYS,
  SELLER_PLAN_PROOF_CONFIRM_PATH,
  SELLER_PLAN_PROOF_PATH,
  SELLER_PLAN_TIERS,
  SELLER_PLAN_WELL_KNOWN_PATH,
  sellerPlanRequirements,
  sellerPlanResourceUrl,
} from "./seller-plan-terms";

const noStore = { "Cache-Control": "no-store" } as const;
const grantStatusCache = { "Cache-Control": "no-store", Vary: "x-vet402-seller-plan-proof" } as const;
const EXPOSE = "WWW-Authenticate, PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Payment-Status";

export type SellerFetch = (url: string, init?: RequestInit) => Promise<Response>;

export type SellerPlanDeps = {
  store: SellerPlanStore;
  nowMs?: () => number;
  verifyPayment?: (payment: BasePaymentPayload, resourceUrl: string, fetchImpl: typeof fetch, requirements: ReturnType<typeof sellerPlanRequirements>, opts: { bazaar: boolean }) => Promise<VerifyResult>;
  settlePayment?: (payment: BasePaymentPayload, resourceUrl: string, fetchImpl: typeof fetch, requirements: ReturnType<typeof sellerPlanRequirements>, opts: { bazaar: boolean }) => Promise<SettleOutcome>;
  cdpConfigured?: () => boolean;
  isOwnWallet?: (payer: string) => Promise<boolean>;
  resolver?: ChainResolver | null;
  fetchImpl?: SellerFetch;
  /** 証明の口の回数制限。既定は consumeIpRateLimit（本番は DB の枠）。 */
  rateLimit?: (key: string, limit: number, windowMs: number) => Promise<IpRateLimitResult>;
  /** Called only after a successful settlement that extends the grant. */
  recordSellerPlanPaid?: (host: string) => void;
};

/**
 * 証明の口の回数制限（2026-12-14 監査 中5）。発行は 1 IP 1 分 5 回、確かめ（外の host へ GET を打つ）は 1 IP 1 分 5 回。
 * host ごとには数えない（他人の連打で持ち主を止めさせない）。
 */
export const SELLER_PLAN_PROOF_LIMIT = 5;
export const SELLER_PLAN_PROOF_WINDOW_MS = 60_000;

/**
 * 払いの口（POST /api/v1/billing/seller-plan）の回数制限（2026-12-14 監査 低E）。証明の口と同じ仕組みで 1 IP 1 分 30 回。
 * 払う人は値段を 1 回聞き、署名を 1 回送り、結果待ちの同じ署名を Retry-After（2 秒）ごとに送り直すので、
 * 1 分に 30 回あれば正しい払いは止まらない。断るのは settle の前で、charged は false。
 */
export const SELLER_PLAN_PAY_LIMIT = 30;
export const SELLER_PLAN_PAY_WINDOW_MS = 60_000;

async function proofLimited(request: NextRequest, deps: SellerPlanDeps, step: "issue" | "confirm"): Promise<NextResponse | null> {
  return ipLimited(request, deps, `seller-plan-proof-${step}`, SELLER_PLAN_PROOF_LIMIT, SELLER_PLAN_PROOF_WINDOW_MS);
}

async function ipLimited(
  request: NextRequest,
  deps: SellerPlanDeps,
  bucket: string,
  limit: number,
  windowMs: number,
  chargedOf: () => Promise<LimitedCharge> = async () => ({ charged: false }),
): Promise<NextResponse | null> {
  const ip = getClientIp(request) ?? "unknown";
  const consume = deps.rateLimit ?? consumeIpRateLimit;
  const result = await consume(`${bucket}:${ip}`, limit, windowMs);
  if (result.allowed) return null;
  const retryAfter = String(result.retryAfter ?? Math.ceil(windowMs / 1000));
  const { charged, received } = await chargedOf();
  const detail = received ? { detail: SAME_SIGNATURE_LIMITED_DETAIL } : {};
  if (result.unavailable) return json({ error: "temporarily_unavailable", charged, ...detail }, 503, { "Retry-After": retryAfter });
  return json({ error: "rate_limited", charged, ...detail }, 429, { "Retry-After": retryAfter });
}

/** received: その署名を前に受けた行を読めた。読めなかった（store の失敗）ときは charged "unknown" で、received は付けない。 */
type LimitedCharge = { charged: boolean | "unknown"; received?: boolean };

const SAME_SIGNATURE_LIMITED_DETAIL =
  "This signature was received before. Do not pay again. Send the same PAYMENT-SIGNATURE after Retry-After to read the result.";

/**
 * 回数制限に当たった払いの口の呼び出しが、すでに受けた署名の再送なら、その行の charged を返す（2026-12-16 差分監査 N2）。
 * 制限は settle の前なので、新しい署名・壊れた署名・偽の署名・別の host の行は false のまま。制限中は settle もチェーンも読まない（行を 1 つ読み、署名を確かめるだけ）。
 */
async function limitedCharged(request: NextRequest, deps: SellerPlanDeps): Promise<LimitedCharge> {
  const header = request.headers.get("PAYMENT-SIGNATURE");
  if (!header) return { charged: false };
  const read = readHost(request);
  if ("error" in read || !read.host) return { charged: false };
  return chargeOfHeader(deps.store, header, read.host);
}

/**
 * すでに受けた署名の再送を、期限と形の検査より前に見つける（2026-12-16 再監査 H1）。
 * 期限まで 60 秒を切った再送を parsePaymentHeader に通すと valid_before_too_soon で charged:false と断ってしまい、
 * 払い済み・結果待ちの行に嘘をつく（買い手が署名し直すと二重に払う）。
 * 行を返すのは、ヘッダの認可が行と同じ（authHash＝署名される 6 つの値）で、署名がその from のものと確かめられたときだけ。
 * 偽の from・nonce では null（今までどおりの検査へ進む）。
 */
async function receivedRow(store: SellerPlanStore, header: string): Promise<{ intake: Intake; row: SellerAuthRow } | null> {
  const match = await matchRow(store, header);
  return match.kind === "matched" ? { intake: match.intake, row: match.row } : null;
}

/**
 * ヘッダの from・nonce で引いた行と、ヘッダの照合結果。
 * none: 行が無い（または from・nonce が読めない）。matched: 認可が行と同じ（authHash）で署名もその from のもの。
 * forged: value は読めたが、認可か署名が行と合わない（この署名の持ち主の払いではない）。
 * unverified: 行はあるが、value が整数として読めず照合できない（2026-12-16 再監査 ④）。
 * store が読めないときは RowStoreUnreadable を投げる。
 */
type RowMatch =
  | { kind: "none" }
  | { kind: "matched"; intake: Intake; row: SellerAuthRow }
  | { kind: "forged"; row: SellerAuthRow }
  | { kind: "unverified"; row: SellerAuthRow };

/** 10 進・hex の文字列、安全な整数の数値を、10 進の文字列に揃える。正の整数でなければ null。 */
function decimalValueOf(value: unknown): string | null {
  let n: bigint;
  if (typeof value === "string" && /^(\d+|0x[0-9a-fA-F]+)$/.test(value)) n = BigInt(value);
  else if (typeof value === "number" && Number.isSafeInteger(value)) n = BigInt(value);
  else return null;
  return n > 0n ? n.toString() : null;
}

async function matchRow(store: SellerPlanStore, header: string): Promise<RowMatch> {
  let raw: { payload?: { authorization?: Record<string, unknown>; signature?: unknown } } & Record<string, unknown>;
  try {
    raw = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  } catch {
    return { kind: "none" };
  }
  const pl = raw?.payload;
  const a = pl?.authorization;
  if (!a || typeof a.from !== "string" || typeof a.nonce !== "string") return { kind: "none" };
  let key: AuthorizationKey;
  try {
    key = authorizationKey(SELLER_PLAN_NETWORK, { from: a.from, nonce: a.nonce });
  } catch {
    return { kind: "none" };
  }
  const row = await readRow(store, key);
  if (!row) return { kind: "none" };
  const value = decimalValueOf(a.value);
  if (value === null || typeof pl?.signature !== "string") return { kind: "unverified", row };
  const auth = { ...a, value, from: readableAddress(a.from), to: typeof a.to === "string" ? readableAddress(a.to) : a.to } as Eip3009Authorization;
  let hash: string;
  try {
    hash = authHash(auth);
  } catch {
    return { kind: "unverified", row };
  }
  if (row.authHash !== hash) return { kind: "forged", row };
  const payment = { ...raw, payload: { ...pl, authorization: auth } } as unknown as BasePaymentPayload;
  if (!(await checkSignature(payment))) return { kind: "forged", row };
  return { kind: "matched", intake: { payment, auth, key, hash }, row };
}

/**
 * 断り（429・400）に書く charged を、既存の行の実際の値にする（2026-12-16 再監査 N2・④）。
 * settled は true、failed は false、それ以外（結果待ち・settle 前・released）は "unknown"。
 * 行が無い・別の host の行・偽の署名は false。照合できない・store が読めないときは "unknown"。
 */
async function chargeOfHeader(store: SellerPlanStore, header: string, host: string): Promise<LimitedCharge> {
  let match: RowMatch;
  try {
    match = await matchRow(store, header);
  } catch {
    return { charged: "unknown" };
  }
  if (match.kind === "none" || match.kind === "forged" || match.row.host !== host) return { charged: false };
  if (match.kind === "unverified") return { charged: "unknown" };
  if (match.row.state === "settled") return { charged: true, received: true };
  if (match.row.state === "failed") return { charged: false };
  return { charged: "unknown", received: true };
}

/** 行を読む store が落ちている（2026-12-16 再監査 L4）。呼び出し側は settle せず 503 charged "unknown" を返す。 */
class RowStoreUnreadable extends Error {
  constructor() {
    super("seller_plan_row_unreadable");
  }
}

async function readRow(store: SellerPlanStore, key: AuthorizationKey): Promise<SellerAuthRow | null> {
  try {
    return await store.get(key);
  } catch (error) {
    logServerErrorSafe("seller_plan_row_unreadable", error);
    throw new RowStoreUnreadable();
  }
}

/**
 * 行を読めないときの答え。この呼び出しでは settle していないが、同じ署名が前の呼び出しで払われたか、
 * 新しい署名に前の行が無いかを確かめられないので charged は "unknown"。
 */
function rowStoreUnavailable(): NextResponse {
  return json(
    {
      error: "temporarily_unavailable",
      charged: "unknown",
      detail: "vet402 could not read its payment records. Nothing was settled by this call. Send the same PAYMENT-SIGNATURE again after Retry-After; do not sign a new payment.",
    },
    503,
    { "Retry-After": "2" },
  );
}

/**
 * 断りの理由に出すのは、決まった語（BadPayment の理由）だけ。内部の例外文は出さない（2026-12-16 再監査 L3）。
 */
function reasonOf(error: unknown): string {
  return error instanceof BadPayment ? error.reason : "payment_invalid";
}

const DECIMAL_VALUE = /^[1-9]\d*$/;

/** ヘッダに authorization があり、その value が 10 進の正の整数の文字列でない（hex・数値・負・小数・先頭 0）。 */
function authorizationValueMalformed(header: string): boolean {
  try {
    const parsed = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { payload?: { authorization?: { value?: unknown } } };
    const auth = parsed?.payload?.authorization;
    if (!auth || typeof auth !== "object") return false;
    return typeof auth.value !== "string" || !DECIMAL_VALUE.test(auth.value);
  } catch {
    return false;
  }
}

function authorizationValueInvalid(charge: LimitedCharge): NextResponse {
  return json(
    {
      error: "authorization_value_invalid",
      charged: charge.charged,
      detail: "authorization.value must be the price in USDC atomic units as a decimal string, such as \"29000000\". Nothing was settled by this call.",
    },
    400,
  );
}

/** listed: host が今も目録にあるか。false のとき、既存の行は結果を返すだけで、新しく settle しない（2026-12-16 差分監査 N1）。 */
/**
 * settleRefusal: 今のヘッダでは新しく settle できない理由（期限まで 60 秒を切った再送など）。
 * あるときは、まだ settle を呼んでいない行を settle せず、その理由で断る（何も引かれていない）。2026-12-16 再監査 H1。
 */
type Ctx = {
  deps: SellerPlanDeps;
  now: () => number;
  host: string;
  listed?: boolean;
  settleRefusal?: string;
  /** Browser /sellers/plan pay POST (x-vet402-seller-plan-browser: 1). */
  browserPay?: boolean;
};

type Intake = { payment: BasePaymentPayload; auth: Eip3009Authorization; key: AuthorizationKey; hash: string };

function json(body: unknown, status: number, headers: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, { status, headers: { ...noStore, ...headers } });
}

export type SellerPlanQuote = {
  tier: SellerPlanTierName;
  amountAtomic: string;
  receivedAtomic: string;
  receivedUsd: string;
  windowEnd: string;
};

// 402 の description は業者の上限が 500 字（超えると支払いの確認が 400 で落ちる）。tests/facilitator-resource-1223.test.ts が見る。
const SELLER_PLAN_402_LEGAL_LINKS =
  " Terms: https://vet402.com/legal/terms. Refunds: https://vet402.com/legal/notice.";
const CATALOG_DESCRIPTION =
  `30 days of the vet402 seller plan for one host, priced from Base USDC paid to it in the last 30 days. No auto-renewal. ${EOA_ONLY_SHORT} ${sellerPlanClientCapNote()}${SELLER_PLAN_402_LEGAL_LINKS}`;
const HOST_DESCRIPTION =
  `30 days of the vet402 seller plan for this URL's host, priced from Base USDC paid to it in the last 30 days. No auto-renewal. ${EOA_ONLY_SHORT} ${sellerPlanClientCapNote()}${SELLER_PLAN_402_LEGAL_LINKS}`;
export { SELLER_PLAN_402_LEGAL_LINKS, CATALOG_DESCRIPTION, HOST_DESCRIPTION };

function challengeBody(host: string | null, quote: SellerPlanQuote | null, error?: string) {
  if (host && !quote) throw new Error("seller_plan_quote_missing");
  const catalog = host === null;
  return {
    x402Version: 2 as const,
    ...(error ? { error } : {}),
    resource: {
      url: sellerPlanResourceUrl(host),
      description: catalog ? CATALOG_DESCRIPTION : HOST_DESCRIPTION,
      mimeType: "application/json",
      serviceName: "vet402 seller plan",
    },
    accepts: catalog
      ? SELLER_PLAN_TIERS.map((tier) => sellerPlanRequirements(tier.amountAtomic))
      : [sellerPlanRequirements(quote!.amountAtomic)],
    sellerPlan: catalog
      ? {
          tiers: [
            { tier: "29", amountAtomic: "29000000", usd: "29", paidUsdBelow: "500" },
            { tier: "99", amountAtomic: "99000000", usd: "99", paidUsdBelow: "5000" },
            { tier: "299", amountAtomic: "299000000", usd: "299", paidUsdAtLeast: "5000" },
          ],
          periodDays: SELLER_PLAN_PERIOD_DAYS,
          renews: false,
        }
      : {
          tier: quote!.tier,
          amountAtomic: quote!.amountAtomic,
          // 2026-12-16: 公開の応答には正確な受取額を載せず、区分だけ（頁と同じ sellerPlanBracketLabel）。
          // 段・額・照合（priceIsQuoted）は quote の正確な値のまま。
          receivedBracket: sellerPlanBracketLabel(quote!.tier),
          windowEnd: quote!.windowEnd,
        },
  };
}

export function sellerPlanPaymentRequired(host: string | null, error?: string, quote: SellerPlanQuote | null = null): NextResponse {
  const body = challengeBody(host, quote, error);
  return json(body, 402, { "Access-Control-Expose-Headers": EXPOSE, "PAYMENT-REQUIRED": b64json(body) });
}

async function refuse402(
  host: string,
  reason: string,
  quote: SellerPlanQuote,
  detail: string | null = nextStepFor(reason),
): Promise<NextResponse> {
  const res = sellerPlanPaymentRequired(host, reason, quote);
  const body = await res.clone().json();
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "no-store");
  headers.delete("content-length");
  return NextResponse.json({ ...body, charged: false, ...(detail ? { detail } : {}) }, { status: 402, headers });
}

const HOST_NOT_PROVEN_DETAIL =
  `Nothing was charged. Prove control of the host first. POST {"host":"<host>"} to ${SELLER_PLAN_PROOF_PATH}, put the token at https://<host>${SELLER_PLAN_WELL_KNOWN_PATH}, then POST the same body to ${SELLER_PLAN_PROOF_CONFIRM_PATH} within 30 minutes.`;
const HOST_REQUIRED_DETAIL =
  `Nothing was charged. Name the seller host in the URL, for example POST ${SELLER_PLAN_PATH}?host=api.example.com, then sign the terms of that 402.`;

function usdOfUnits(units: bigint): string {
  const cents = units / 10_000n;
  return `$${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}

/** 断る理由を本文で言う。条件は seller-plan-retest-waitlist の sellerPlanBuyableListingWhere と同じ。 */
export const SELLER_PLAN_NOT_LISTED_DETAIL =
  "The plan's re-measure buys one listing on this host, and the vet402 catalog has none it can buy. " +
  "vet402 buys an active listing paid in USDC on Base over https, priced at or under " +
  `${usdOfUnits(MAX_PER_PURCHASE_UNITS)} per call. ` +
  "The call is GET, including when the listing does not name a method, or POST when the vet402 catalog records that the seller declared a request body. " +
  "Nothing was charged.";

function hostNotListed(): NextResponse {
  return json({ error: "host_not_listed", charged: false, detail: SELLER_PLAN_NOT_LISTED_DETAIL }, 404);
}

/** charged: 行を読めて settle を送っていなければ false。署名つきで行を読んでいなければ "unknown"。 */
function notReady(charged: false | "unknown" = false): NextResponse {
  return json({ error: "seller_plan_not_ready", charged, ...(charged === "unknown" ? { detail: SAME_SIGNATURE_DETAIL } : {}) }, 503);
}

type QuoteResult = { ok: true; quote: SellerPlanQuote } | { ok: false; response: NextResponse };

async function quoteFor(store: SellerPlanStore, host: string): Promise<SellerPlanQuote> {
  const raw = await store.receipt(host);
  const receivedAtomic = normalizeReceiptAtomic(raw.receivedAtomic);
  const tier = sellerPlanTierForReceipt(receivedAtomic);
  return {
    tier: tier.tier,
    amountAtomic: tier.amountAtomic,
    receivedAtomic,
    receivedUsd: sellerPlanUsdFromAtomic(receivedAtomic),
    windowEnd: raw.windowEnd,
  };
}

/**
 * 受取が数えられない（表が無い・額が数字でない・小数が残る）ときは 503 seller_plan_not_ready。請求しない。
 * 安い段にも 503 temporarily_unavailable にもしない（openapi のとおり・2026-12-14 監査 低8）。
 */
export function isReceiptUncountable(error: unknown): boolean {
  if (isMissingSchemaError(error)) return true;
  if (error instanceof Error && (error.message === "receipt_not_atomic" || error.message === "seller_plan_receipt_unreadable")) {
    return true;
  }
  if (error instanceof SyntaxError || error instanceof RangeError) return true;
  const code = error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : "";
  // 22P02 invalid_text_representation（amount::numeric が数字でない）・22003 numeric_value_out_of_range
  return code === "22P02" || code === "22003";
}

async function loadQuote(store: SellerPlanStore, host: string): Promise<QuoteResult> {
  try {
    return { ok: true, quote: await quoteFor(store, host) };
  } catch (error) {
    if (isReceiptUncountable(error)) {
      if (!isMissingSchemaError(error)) logServerErrorSafe("seller_plan_receipt_uncountable", error);
      return { ok: false, response: notReady() };
    }
    throw error;
  }
}

function peekAuthorizationValue(header: string): string | null {
  try {
    const parsed = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as {
      payload?: { authorization?: { value?: unknown } };
    };
    const value = parsed.payload?.authorization?.value;
    if (typeof value === "string" && /^[1-9]\d*$/.test(value)) return value;
    return null;
  } catch {
    return null;
  }
}

/**
 * exact なので、署名の額は今の 402 で示した額と完全に一致したときだけ受ける（2026-12-14 監査 高3）。
 * 多く払う署名も、段が変わった後の古い額の署名も settle しない（新しい 402 を返す）。行の tier と額は常に一致する。
 */
function priceIsQuoted(paid: string, quotedAmount: string): boolean {
  return isSellerPlanPrice(paid) && paid === quotedAmount;
}

function readHost(request: NextRequest): { host: string | null } | { error: "host_invalid" } {
  const raw = request.nextUrl.searchParams.get("host");
  if (raw === null || raw.trim() === "") return { host: null };
  const host = parseSellerHostParam(raw);
  if (!host) return { error: "host_invalid" };
  return { host };
}

function nowOf(deps: SellerPlanDeps): number {
  return (deps.nowMs ?? Date.now)();
}

function intakeOf(payment: BasePaymentPayload): Intake {
  const auth = (payment.payload as { authorization: Eip3009Authorization }).authorization;
  const key = authorizationKey(SELLER_PLAN_NETWORK, auth);
  return { payment, auth, key, hash: authHash(auth) };
}

async function ownWallet(deps: SellerPlanDeps, payer: string): Promise<boolean> {
  if (deps.isOwnWallet) return deps.isOwnWallet(payer);
  return isOwnOveragePayer({ network: SELLER_PLAN_NETWORK, payer });
}

function chainAuth(row: SellerAuthRow): ChainAuthorization {
  return {
    network: row.network,
    payer: row.payer,
    nonce: row.nonce,
    payTo: row.payTo,
    valueAtomic: row.valueAtomic,
    validAfter: row.validAfter,
    validBefore: row.validBefore,
  };
}

async function grantResponse(c: Ctx, key: AuthorizationKey, tx: string, paymentResponse: string | null, first: boolean): Promise<NextResponse> {
  const granted = await c.deps.store.grantIfNeeded(key, new Date(c.now()).toISOString(), SELLER_PLAN_PERIOD_DAYS).catch((error) => {
    logServerErrorSafe("seller_plan_grant_failed", error);
    return null;
  });
  if (!granted)
    return json({ error: "seller_plan_pending", charged: true, tx, detail: PAID_NOT_GRANTED_DETAIL }, 503, { "Retry-After": "2" });
  const headers: Record<string, string> = {
    "Access-Control-Expose-Headers": EXPOSE,
    "X-Payment-Status": first || granted.extended ? "settled" : "already_settled",
  };
  if (paymentResponse) headers["PAYMENT-RESPONSE"] = paymentResponse;
  if (granted.extended) {
    try {
      if (c.deps.recordSellerPlanPaid) c.deps.recordSellerPlanPaid(c.host);
      else recordSellerPlanFunnelStep("/sellers/plan", c.host, "seller_plan_paid");
    } catch {
      /* funnel must not undo a settled payment */
    }
  }
  return json(
    {
      ok: true,
      charged: first || granted.extended,
      // charged は「この呼び出しで取ったか」。応答を失った人の再送には、もう払えていると言う（低5）。
      already_paid: !(first || granted.extended),
      plan: "seller",
      host: c.host,
      period_end: granted.periodEnd,
      extended: granted.extended,
      tx,
      days: SELLER_PLAN_PERIOD_DAYS,
      renews: false,
    },
    200,
    headers,
  );
}

export const SAME_SIGNATURE_DETAIL =
  "Do not pay again. Send the same PAYMENT-SIGNATURE to read the result. A new signature is refused until this payment is finished.";

function waitUnknown(): NextResponse {
  return json(
    {
      error: "seller_plan_pending",
      charged: "unknown",
      detail: SAME_SIGNATURE_DETAIL,
    },
    202,
    { "Retry-After": "2" },
  );
}

async function refuseWithQuote(store: SellerPlanStore, host: string, reason: string, detail?: string | null): Promise<NextResponse> {
  const loaded = await loadQuote(store, host);
  if (!loaded.ok) return loaded.response;
  return refuse402(host, reason, loaded.quote, detail);
}

async function chainDecision(c: Ctx, row: SellerAuthRow): Promise<NextResponse | null> {
  const resolver = c.deps.resolver;
  if (!resolver) return null;
  const resolved = await resolver.resolve(chainAuth(row));
  if (resolved.kind === "failed") {
    await c.deps.store.markFailed(row, resolved.reason);
    if (c.listed === false) return hostNotListed();
    return refuseWithQuote(c.deps.store, c.host, resolved.reason);
  }
  if (resolved.kind !== "settled") return null;
  const payer = getAddress(row.payer);
  await c.deps.store.resolveSettled(row, resolved.tx.toLowerCase(), await ownWallet(c.deps, payer));
  return grantResponse(c, row, resolved.tx.toLowerCase(), null, false);
}

/** 送る前に閉じた行の理由。この署名は二度と使わない。 */
const EARLIER_PAYMENT_FIRST = "earlier_payment_first";

/**
 * 行を入れる間に、同じ host の前の支払いが確定していた。この署名は送らずに行を閉じ、前の支払いで付与を終わらせる。
 * 付与がもう終わっていても閉じる。同じ署名の再送で続けると、枠が付いた後に 2 回目を引く（同時に来た 2 つ目の署名は使わない、と同じ）。
 */
async function finishEarlierInstead(c: Ctx, intake: Intake): Promise<NextResponse> {
  const { store } = c.deps;
  if (!(await store.releaseUnsent(intake.key, EARLIER_PAYMENT_FIRST))) {
    // 同じ署名の別の要求が先に行を進めた。送ったかもしれないので、言い切らない。
    return json(
      errorBody({
        error: "seller_plan_pending",
        message: "Another request with this signature is being processed. This request did not send the payment.",
        charged: "unknown",
        detail: SAME_SIGNATURE_DETAIL,
      }),
      503,
      { "Retry-After": "2" },
    );
  }
  const [earlier] = await store.openRowsForHost(c.host, intake.key.payer, Math.floor(c.now() / 1000), 1);
  return earlier?.state === "settled" && earlier.tx ? answerEarlierPayment(c, earlier, earlier.tx) : signatureNotUsed();
}

/** 使わないと決めた署名。新しい支払い条件は出さない。 */
function signatureNotUsed(): NextResponse {
  return json({ error: "seller_plan_signature_refused", charged: false, detail: SELLER_PLAN_SIGNATURE_REFUSED_DETAIL }, 409);
}

async function claimAndSettle(c: Ctx, intake: Intake): Promise<NextResponse> {
  if (!(await c.deps.store.markSettling(intake.key))) {
    const row = await c.deps.store.get(intake.key);
    if (row?.state === "received") return finishEarlierInstead(c, intake);
    if (row) return continueRow(c, intake, row);
    return json({ error: "temporarily_unavailable", charged: false }, 503, { "Retry-After": "2" });
  }
  const paid = sellerPlanRequirements(intake.auth.value);
  const outcome = await (c.deps.settlePayment ?? settlePayment)(
    intake.payment,
    sellerPlanResourceUrl(c.host),
    fetch,
    paid,
    { bazaar: false },
  );
  const signal = classifyCdpSettle(outcome);
  if (signal.kind === "rejected_pre_record") {
    await c.deps.store.finishReleased(intake.key, signal.reason);
    return refuseWithQuote(
      c.deps.store,
      c.host,
      signal.reason,
      nextStepAfterSettleRefusal(signal.reason, Number(intake.auth.validBefore), Math.floor(c.now() / 1000), false),
    );
  }
  if (signal.kind === "unknown") {
    await c.deps.store.finishPending(intake.key, signal.reason ?? signal.detail);
    return json(
      { error: "settlement_unknown", charged: "unknown", detail: SAME_SIGNATURE_DETAIL },
      503,
      { "Retry-After": "2" },
    );
  }
  const tx = signal.result.transaction.toLowerCase();
  const paymentResponse = b64json(signal.result);
  try {
    const payer = getAddress(intake.auth.from);
    await c.deps.store.finishSettled(intake.key, tx, paymentResponse, await ownWallet(c.deps, payer));
  } catch (error) {
    logServerErrorSafe("seller_plan_record_failed", error);
    return json({ error: "seller_plan_pending", charged: true, tx, detail: PAID_NOT_GRANTED_DETAIL }, 503, { "Retry-After": "2" });
  }
  return grantResponse(c, intake.key, tx, paymentResponse, true);
}

async function continueRow(c: Ctx, intake: Intake, row: SellerAuthRow): Promise<NextResponse> {
  if (row.host !== c.host) return json({ error: "payment_already_used", charged: false }, 409);
  if (row.authHash !== intake.hash) return json({ error: "authorization_conflict", charged: false }, 409);
  if (row.state === "settled" && row.tx) return grantResponse(c, intake.key, row.tx, row.paymentResponse, false);
  const unlisted = c.listed === false;
  if (row.state === "failed" && row.failureReason === USED_BEFORE_RECORDED) return usedBeforeRecorded();
  if (row.state === "failed") {
    const reason = row.failureReason ?? "payment_failed";
    const detail = reason === "facilitator_unavailable" ? FACILITATOR_UNAVAILABLE_SIGN_AGAIN_DETAIL : nextStepFor(reason);
    return unlisted ? hostNotListed() : refuseWithQuote(c.deps.store, c.host, reason, detail);
  }
  if (row.state === "verifying") return waitUnknown();
  // released でもチェーンを先に読む。第三者がその認可をチェーンに出していれば、払われている（2026-12-14 監査 高2）。
  const decided = await chainDecision(c, row);
  if (decided) return decided;
  if (row.state === "released" && row.failureReason === EARLIER_PAYMENT_FIRST) return signatureNotUsed();
  if (row.state === "released") {
    if (unlisted) return hostNotListed();
    const reason = row.failureReason ?? "payment_released";
    return refuseWithQuote(c.deps.store, c.host, reason, nextStepAfterSettleRefusal(reason, row.validBefore, Math.floor(c.now() / 1000), false));
  }
  if (row.settleCalls > 0 || row.state === "pending" || row.state === "settling") return waitUnknown();
  // まだ settle を呼んでいない行（settle 前に落ちた等）。目録に無い host では新しく settle しない（何も引かれていない）。
  if (unlisted) return hostNotListed();
  if (c.settleRefusal) return refuseWithQuote(c.deps.store, c.host, c.settleRefusal);
  return claimAndSettle(c, intake);
}

/**
 * 止めた行が新しい署名を通すようになる見込みの時刻（2026-12-14 再監査 新3）。
 * released は valid_before を過ぎれば止めない。received・settling・pending は、チェーン時刻が
 * valid_before + 確認待ち（PRO_USDC_CONFIRM_SEC）に届くと、未使用なら failed と読める（この口でも cron でも）。
 * その時刻を過ぎてもまだ止まっている（チェーンが読めない等）なら、1 分後にもう一度。
 */
function retryAtFor(row: SellerAuthRow, nowSec: number): number {
  const at = row.state === "released" ? row.validBefore : row.validBefore + PRO_USDC_CONFIRM_SEC;
  return at > nowSec ? at : nowSec + 60;
}

/**
 * 確認中（verifying）の行をもう一度見に来るまでの秒数。settle はまだ送っていないので、確認で断られるとすぐ閉じ、通れば決済に進む。
 * 期限までの約 16 分を待たせない。1 分後に終わっているとは限らないので、「閉じた」とも「払ってよい」とも言わない。
 */
const CHECKING_LOOK_AGAIN_SEC = 60;

/** 1 回の要求で読む、終わっていない行の上限。超えたら新しい署名は止める。 */
const OPEN_ROWS_PER_REQUEST = 4;

/** Browser /sellers/plan pay POST sets this so a second signature for the same quote is not settled (API extend omits it). */
export const SELLER_PLAN_BROWSER_PAY_HEADER = "x-vet402-seller-plan-browser";

function browserPayRequest(request: NextRequest): boolean {
  return request.headers.get(SELLER_PLAN_BROWSER_PAY_HEADER) === "1";
}

function grantIsActive(periodEnd: string, nowMs: number): boolean {
  return Date.parse(periodEnd) > nowMs;
}

function browserAlreadyPaidResponse(host: string, periodEnd: string): NextResponse {
  return json(
    {
      ok: false,
      charged: false,
      error: "seller_plan_already_paid",
      host,
      period_end: periodEnd,
      extended: false,
      days: SELLER_PLAN_PERIOD_DAYS,
      renews: false,
    },
    200,
  );
}

async function refuseBrowserDuplicatePayment(
  store: SellerPlanStore,
  host: string,
  payer: string,
  nowMs: number,
): Promise<NextResponse | null> {
  const nowIso = new Date(nowMs).toISOString();
  const prior = (await store.latestFulfilledGrant(host, payer, nowIso)) ?? (await store.grantForHost(host));
  if (!prior || !grantIsActive(prior.periodEnd, nowMs)) return null;
  return browserAlreadyPaidResponse(host, prior.periodEnd);
}

async function finishBrowserActiveGrant(c: Ctx, key: AuthorizationKey, periodEnd: string): Promise<NextResponse> {
  const notReady = await rememberBrowserRefusedPaymentOpen(c, key);
  if (notReady) return notReady;
  return browserAlreadyPaidResponse(c.host, periodEnd);
}

async function browserDuplicateBeforeSettle(c: Ctx, payer: string, key: AuthorizationKey): Promise<NextResponse | null> {
  if (!c.browserPay) return null;
  const dup = await refuseBrowserDuplicatePayment(c.deps.store, c.host, payer, c.now());
  if (!dup) return null;
  try {
    await c.deps.store.rememberBrowserRefusedAuthorization(key);
  } catch (error) {
    if (isMissingSchemaError(error)) return notReady();
    throw error;
  }
  return dup;
}

async function answerEarlierPayment(c: Ctx, row: SellerAuthRow, tx: string): Promise<NextResponse> {
  const granted = await grantResponse(c, row, tx, null, false);
  if (granted.status !== 200) {
    // 前の支払いは受け取り済みで、付与だけがまだ書けない。この署名では引かない（前の払い手の取引は載せない）。
    return json(
      errorBody({
        error: "seller_plan_pending",
        message: "vet402 received an earlier payment for this host and its plan is not written yet.",
        charged: false,
        new_signature_charged: false,
        detail: EARLIER_PAID_NOT_GRANTED_DETAIL,
      }),
      503,
      { "Retry-After": "2" },
    );
  }
  const body = (await granted.clone().json()) as Record<string, unknown>;
  const headers = new Headers(granted.headers);
  headers.delete("content-length");
  return NextResponse.json(
    { ...body, new_signature_charged: false, detail: "An earlier payment for this host settled on chain. The new signature was not used." },
    { status: 200, headers },
  );
}

const EARLIER_PAID_NOT_GRANTED_DETAIL =
  "This signature was not used and will not be charged. Do not sign a new payment. vet402 also tries again on its own. If the plan is still missing after 15 minutes, write to support@vet402.com with the transaction of the earlier payment.";

/**
 * 新しい署名を settle する前に、その host の終わっていない行をチェーンで確かめる（Pro の proRowBlocksNewPayment と
 * confirmAccountOpenRows に当たる。2026-12-14 監査 高1）。
 * 着金があれば（決済済みで付与だけがまだの行も）枠を付けて返す（新しい署名は settle しない）。まだ使える・読めない行があれば 409 で止める。
 * 全部 failed になったときだけ null（新しい署名へ進む）。
 * released は同じ払い手の行だけを読む（2026-12-14 監査 中B）。別の払い手の released は facilitator が settle 前に断った
 * 署名で、vet402 はその行を二度と settle しない（markSettling は received だけ）。チェーンに出せるのはその署名を持つ
 * 払い手だけなので、他人の断られた署名で持ち主の購入を止めない。その行は cron がチェーンで読んで決着させる。
 * vet402 が settle を呼ぶ行（received・settling・pending）は、払い手を問わず host ごとに 1 つのまま（一意の索引）。
 */
async function settleOpenRowsFirst(c: Ctx, payer: string, nowSec: number): Promise<NextResponse | null> {
  const rows = await c.deps.store.openRowsForHost(c.host, payer, nowSec, OPEN_ROWS_PER_REQUEST + 1);
  if (rows.length === 0) return null;
  let holdUntil = 0;
  // 止めた行が全部、確認中か。1 つでも別の状態があれば、長い方の時刻を言う。
  let onlyChecking = rows.length <= OPEN_ROWS_PER_REQUEST;
  const hold = (row: SellerAuthRow) => {
    if (row.state !== "verifying") onlyChecking = false;
    holdUntil = Math.max(holdUntil, retryAtFor(row, nowSec));
  };
  for (const row of rows.slice(0, OPEN_ROWS_PER_REQUEST)) {
    // 決済済みで付与だけがまだの行。チェーンは読まず、その支払いで付与を終わらせる。
    if (row.state === "settled" && row.tx) return answerEarlierPayment(c, row, row.tx);
    const resolver = c.deps.resolver;
    if (!resolver) {
      hold(row);
      continue;
    }
    let resolved: Awaited<ReturnType<ChainResolver["resolve"]>>;
    try {
      resolved = await resolver.resolve(chainAuth(row));
    } catch {
      hold(row);
      continue;
    }
    if (resolved.kind === "settled") {
      const tx = resolved.tx.toLowerCase();
      await c.deps.store.resolveSettled(row, tx, await ownWallet(c.deps, getAddress(row.payer)));
      return answerEarlierPayment(c, row, tx);
    }
    if (resolved.kind === "failed") {
      await c.deps.store.markFailed(row, resolved.reason);
      continue;
    }
    hold(row);
  }
  if (rows.length > OPEN_ROWS_PER_REQUEST) holdUntil = Math.max(holdUntil, nowSec + 60);
  if (holdUntil === 0) return null;
  return onlyChecking ? checkingPaymentRefusal(nowSec) : openPaymentRefusal(holdUntil, nowSec);
}

const SELLER_PLAN_PAYMENT_OPEN_READ_RESULT =
  "If it is yours, send that same PAYMENT-SIGNATURE again to read its result.";
const SELLER_PLAN_PAYMENT_OPEN_RETRY =
  "Otherwise sign a new authorization after retry_at. This signature will not be charged.";

const SELLER_PLAN_SIGNATURE_REFUSED_DETAIL =
  "This signature is not used. Send the PAYMENT-SIGNATURE of the earlier payment to read its result. To pay, sign a new authorization.";

function sellerPlanPaymentOpenDetail(checking: boolean): string {
  const lead = checking
    ? "An earlier payment for this host is still being checked."
    : "An earlier payment for this host is not finished yet.";
  return `${lead} ${SELLER_PLAN_PAYMENT_OPEN_READ_RESULT} ${SELLER_PLAN_PAYMENT_OPEN_RETRY}`;
}

function checkingPaymentRefusal(nowSec: number): NextResponse {
  return openPaymentRefusal(nowSec + CHECKING_LOOK_AGAIN_SEC, nowSec, {
    earlier_payment: "checking",
    detail: sellerPlanPaymentOpenDetail(true),
  });
}

function openPaymentRefusal(holdUntil: number, nowSec: number, checking?: { earlier_payment: "checking"; detail: string }): NextResponse {
  const retryAfter = Math.max(2, Math.min(3700, holdUntil - nowSec));
  return json(
    {
      error: "seller_plan_payment_open",
      charged: false,
      retry_after_sec: retryAfter,
      retry_at: new Date((nowSec + retryAfter) * 1000).toISOString(),
      detail: checking?.detail ?? sellerPlanPaymentOpenDetail(false),
      ...checking,
    },
    409,
    { "Retry-After": String(retryAfter) },
  );
}

function refuseRememberFailed(): NextResponse {
  logServerErrorSafe("seller_plan_refuse_remember_failed", new Error("remember refused authorization"));
  return signatureNotUsed();
}

/**
 * ページ/API とも、開いている支払いで断った（または前の支払いの結果だけ返した）署名を覚え、二度と settle しない。
 * 2回とも覚えられなかった時は 409 で「使わない」と答えるだけで、前の支払いが閉じた後の再送は止められない。
 */
async function rememberBrowserRefusedPaymentOpen(
  c: Ctx,
  key: AuthorizationKey,
  answered = false,
  refusedOpen = false,
): Promise<NextResponse | null> {
  if (!c.browserPay && !answered && !refusedOpen) return null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await c.deps.store.rememberBrowserRefusedAuthorization(key);
      return null;
    } catch (error) {
      if (isMissingSchemaError(error)) return notReady();
      if (attempt === 0) continue;
      return refuseRememberFailed();
    }
  }
  return refuseRememberFailed();
}

/** 409 seller_plan_payment_open を返す前に、API も含め拒否の表へ書く。書けなければ 409 seller_plan_signature_refused。 */
async function refuseSellerPlanPaymentOpen(c: Ctx, key: AuthorizationKey, refusal: NextResponse): Promise<NextResponse> {
  const notReady = await rememberBrowserRefusedPaymentOpen(c, key, false, true);
  if (notReady) return notReady;
  return refusal;
}

type OpenInsertOutcome = { inserted: boolean; activeGrantPeriodEnd?: string };

async function insertOpenRow(
  c: Ctx,
  intake: Intake,
  quote: SellerPlanQuote,
  paid: ReturnType<typeof sellerPlanRequirements>,
): Promise<OpenInsertOutcome> {
  const row = {
    ...intake.key,
    authHash: intake.hash,
    host: c.host,
    payTo: paid.payTo.toLowerCase(),
    valueAtomic: intake.auth.value,
    tier: quote.tier,
    validAfter: Number(intake.auth.validAfter),
    validBefore: Number(intake.auth.validBefore),
  };
  if (c.browserPay) {
    const result = await c.deps.store.insertReceivedBrowser(row, intake.key.payer, new Date(c.now()).toISOString());
    if (result.kind === "active_grant") return { inserted: false, activeGrantPeriodEnd: result.periodEnd };
    return { inserted: result.kind === "inserted" };
  }
  const inserted = await c.deps.store.insertReceived(row);
  return { inserted };
}

async function afterOpenInsert(c: Ctx, intake: Intake, outcome: OpenInsertOutcome): Promise<NextResponse | null> {
  if (outcome.activeGrantPeriodEnd) return finishBrowserActiveGrant(c, intake.key, outcome.activeGrantPeriodEnd);
  if (outcome.inserted) return null;
  const row = await c.deps.store.get(intake.key);
  // 同じ鍵の行が無いのに入らなかった = 同じ host の別の署名が先に開いた行を取った（同時の 2 本目）。facilitator に送らない。
  if (!row) {
    const nowSec = Math.floor(c.now() / 1000);
    return refuseSellerPlanPaymentOpen(c, intake.key, checkingPaymentRefusal(nowSec));
  }
  return continueRow(c, intake, row);
}

/**
 * facilitator が「その nonce はもう使われた」と言った。vet402 の記録に無い認可を、誰かがチェーンに出している。
 * 払った人が誰かは公開の情報から決められないので、この host には枠を付けない。お金は動いたかもしれないので、新しい支払い条件も出さない。
 */
function usedBeforeRecorded(): NextResponse {
  return json({ error: "payment_already_used", charged: "unknown", detail: USED_BEFORE_RECORDED_DETAIL }, 409);
}

/** SQL 前: verify が通ってから received を入れる。検証前の行は作らない。 */
async function openAndSettleAfterVerify(
  c: Ctx,
  intake: Intake,
  quote: SellerPlanQuote,
  paid: ReturnType<typeof sellerPlanRequirements>,
): Promise<NextResponse> {
  try {
    const verified = await (c.deps.verifyPayment ?? verifyPayment)(
      intake.payment,
      sellerPlanResourceUrl(c.host),
      fetch,
      paid,
      { bazaar: false },
    );
    if (!verified.isValid) {
      if (nonceWasUsed(verified.invalidReason)) {
        const row = await c.deps.store.get(intake.key);
        return row ? continueRow(c, intake, row) : usedBeforeRecorded();
      }
      return refuse402(c.host, verified.invalidReason ?? "payment_invalid", quote);
    }
  } catch {
    return json({ error: "facilitator_unavailable", charged: false, detail: FACILITATOR_UNAVAILABLE_DETAIL }, 502);
  }
  const insertOutcome = await insertOpenRow(c, intake, quote, paid);
  const blocked = await afterOpenInsert(c, intake, insertOutcome);
  if (blocked) return blocked;
  const dupBeforeSettle = await browserDuplicateBeforeSettle(c, intake.key.payer, intake.key);
  if (dupBeforeSettle) return dupBeforeSettle;
  return claimAndSettle(c, intake);
}

async function openAndSettle(c: Ctx, intake: Intake, quote: SellerPlanQuote): Promise<NextResponse> {
  if (!(c.deps.cdpConfigured ?? cdpConfigured)()) {
    return json({ error: "facilitator_unconfigured", charged: false }, 503);
  }
  const paid = sellerPlanRequirements(intake.auth.value);
  if (!(await c.deps.store.canWriteVerifying())) {
    return openAndSettleAfterVerify(c, intake, quote, paid);
  }
  let insertOutcome: OpenInsertOutcome;
  try {
    insertOutcome = await insertOpenRow(c, intake, quote, paid);
  } catch (error) {
    if (!(await c.deps.store.canWriteVerifying())) {
      return openAndSettleAfterVerify(c, intake, quote, paid);
    }
    throw error;
  }
  const blocked = await afterOpenInsert(c, intake, insertOutcome);
  if (blocked) return blocked;
  try {
    const verified = await (c.deps.verifyPayment ?? verifyPayment)(
      intake.payment,
      sellerPlanResourceUrl(c.host),
      fetch,
      paid,
      { bazaar: false },
    );
    if (!verified.isValid) {
      if (nonceWasUsed(verified.invalidReason)) {
        await c.deps.store.markFailed(intake.key, USED_BEFORE_RECORDED);
        return usedBeforeRecorded();
      }
      await c.deps.store.markFailed(intake.key, verified.invalidReason ?? "payment_invalid");
      return refuse402(c.host, verified.invalidReason ?? "payment_invalid", quote);
    }
  } catch {
    await c.deps.store.markFailed(intake.key, "facilitator_unavailable");
    return json({ error: "facilitator_unavailable", charged: false, detail: FACILITATOR_UNAVAILABLE_SIGN_AGAIN_DETAIL }, 502);
  }
  if (!(await c.deps.store.markVerified(intake.key))) {
    const row = await c.deps.store.get(intake.key);
    if (!row) return json({ error: "temporarily_unavailable", charged: false }, 503, { "Retry-After": "2" });
    if (row.state !== "received") return continueRow(c, intake, row);
  }
  const dupBeforeSettle = await browserDuplicateBeforeSettle(c, intake.key.payer, intake.key);
  if (dupBeforeSettle) return dupBeforeSettle;
  return claimAndSettle(c, intake);
}

export async function handleSellerPlan(request: NextRequest, deps: SellerPlanDeps): Promise<NextResponse> {
  const now = () => nowOf(deps);
  const limited = await ipLimited(request, deps, "seller-plan-pay", SELLER_PLAN_PAY_LIMIT, SELLER_PLAN_PAY_WINDOW_MS, () =>
    limitedCharged(request, deps),
  );
  if (limited) return limited;
  const read = readHost(request);
  if ("error" in read) return json({ error: "host_invalid", charged: false }, 400);
  const header = request.headers.get("PAYMENT-SIGNATURE");
  if (!header && !read.host) return sellerPlanPaymentRequired(null);
  // 届ける側が買える listing の無い host の枠には中身（測り直し）が無い。新しい払いは settle の前に断る（2026-12-14 監査 中6・中A）。
  // ただし、すでに受けた署名の再送は、host が後から目録を外れても既存の行の結果を返す（2026-12-16 差分監査 N1）。
  // そのため listed は先に読むだけにし、断るのは既存の行を読んだ後（新しい行だけ）。それまでの断りも、目録に無い host には値段（402）でなく 404 を返す。
  let hostListed = true;
  if (read.host) {
    try {
      if (!(await deps.store.proven(read.host))) return json({ error: "host_not_proven", charged: false, detail: HOST_NOT_PROVEN_DETAIL }, 403);
      hostListed = await deps.store.listed(read.host);
    } catch (error) {
      if (isMissingSchemaError(error)) return notReady(header ? "unknown" : false);
      throw error;
    }
  }
  if (read.host && !hostListed && !header) return hostNotListed();
  const refuse = (host: string, reason: string) => (hostListed ? refuseWithQuote(deps.store, host, reason) : hostNotListed());
  if (!header) {
    const loaded = await loadQuote(deps.store, read.host!);
    if (!loaded.ok) return loaded.response;
    return sellerPlanPaymentRequired(read.host, undefined, loaded.quote);
  }
  if (!read.host) return json({ error: "host_required", charged: false, detail: HOST_REQUIRED_DETAIL }, 400);

  const nowSec = Math.floor(now() / 1000);
  // 400 でも settle はしない。charged は、同じ from・nonce の既存の行の実際の値（2026-12-16 再監査 ④）。
  if (authorizationValueMalformed(header)) return authorizationValueInvalid(await chargeOfHeader(deps.store, header, read.host));
  let resent: Awaited<ReturnType<typeof receivedRow>>;
  try {
    resent = await receivedRow(deps.store, header);
  } catch (error) {
    if (error instanceof RowStoreUnreadable) return rowStoreUnavailable();
    throw error;
  }
  if (resent) {
    // 既存の行の結果を返す。今のヘッダが新しい settle に足りないとき（期限切れ間近など）は、その理由を持たせて settle だけ止める。
    let settleRefusal: string | undefined;
    try {
      parsePaymentHeader(header, nowSec, sellerPlanRequirements(resent.intake.auth.value), PLAN_MIN_VALIDITY_SEC);
    } catch (error) {
      settleRefusal = reasonOf(error);
    }
    return continueRow({ deps, now, host: read.host, listed: hostListed, settleRefusal }, resent.intake, resent.row);
  }
  const peeked = peekAuthorizationValue(header);
  let payment: BasePaymentPayload;
  try {
    if (!peeked) throw new BadPayment("payment_header_shape");
    payment = parsePaymentHeader(header, nowSec, sellerPlanRequirements(peeked), PLAN_MIN_VALIDITY_SEC);
  } catch (error) {
    return refuse(read.host, reasonOf(error));
  }
  const intake = intakeOf(payment);
  const auth = intake.auth;
  if (Number(auth.validBefore) > nowSec + PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC) {
    return refuse(read.host, "valid_before_too_late");
  }
  if (Number(auth.validBefore) - Math.max(Number(auth.validAfter), nowSec) > PRO_USDC_MAX_WINDOW_SEC) {
    return refuse(read.host, "authorization_window_too_long");
  }
  const browserPay = browserPayRequest(request);
  if (!(await checkSignature(payment))) {
    const reason = await signatureRefusal(auth, (payment.payload as { signature?: unknown }).signature);
    // /sellers/plan のページは知っている語だけを「課金していない」と読む。知らせる語を増やすまで、ページには今までの語を返す。
    return refuse(read.host, browserPay ? "signature_does_not_match_from" : reason);
  }

  const c: Ctx = { deps, now, host: read.host, listed: hostListed, browserPay };
  let existing: SellerAuthRow | null;
  try {
    existing = await readRow(deps.store, intake.key);
  } catch (error) {
    if (error instanceof RowStoreUnreadable) return rowStoreUnavailable();
    throw error;
  }
  if (existing) return continueRow(c, intake, existing);
  if (!hostListed) return hostNotListed();

  const loaded = await loadQuote(deps.store, read.host);
  if (!loaded.ok) return loaded.response;
  if (!priceIsQuoted(intake.auth.value, loaded.quote.amountAtomic)) {
    const reason = BigInt(intake.auth.value) < BigInt(loaded.quote.amountAtomic) ? "amount_below_tier" : "amount_is_not_the_quote";
    return refuse402(read.host, reason, loaded.quote);
  }
  const blocked = await settleOpenRowsFirst(c, intake.key.payer, nowSec);
  if (blocked) {
    const blockedBody = (await blocked.clone().json().catch(() => ({}))) as { error?: string };
    const paymentOpen409 = blocked.status === 409 && blockedBody.error === "seller_plan_payment_open";
    if (paymentOpen409) return refuseSellerPlanPaymentOpen(c, intake.key, blocked);
    // 「この署名は使わない」と言ったので、200 でも 503 でも覚える。
    const notReady = await rememberBrowserRefusedPaymentOpen(c, intake.key, true, false);
    if (notReady) {
      if (blocked.status === 200) {
        const body = (await blocked.clone().json()) as Record<string, unknown>;
        const detail = [body.detail, SELLER_PLAN_SIGNATURE_REFUSED_DETAIL].filter(Boolean).join(" ");
        logServerErrorSafe("seller_plan_refuse_remember_failed", new Error("after earlier payment grant"));
        const headers = new Headers(blocked.headers);
        headers.delete("content-length");
        return NextResponse.json({ ...body, detail }, { status: 200, headers });
      }
      return notReady;
    }
    return blocked;
  }
  try {
    if (await deps.store.isBrowserRefusedAuthorization(intake.key)) {
      return signatureNotUsed();
    }
  } catch (error) {
    if (isMissingSchemaError(error)) return notReady();
    throw error;
  }
  if (browserPayRequest(request)) {
    const dup = await refuseBrowserDuplicatePayment(deps.store, read.host, intake.key.payer, now());
    if (dup) {
      try {
        await deps.store.rememberBrowserRefusedAuthorization(intake.key);
      } catch (error) {
        if (isMissingSchemaError(error)) return notReady();
        throw error;
      }
      return dup;
    }
  }
  return openAndSettle(c, intake, loaded.quote);
}

/** Matches seller-plan-browser SELLER_PLAN_PROOF_HEADER. */
export const SELLER_PLAN_PROOF_HEADER = "x-vet402-seller-plan-proof";

function readSellerPlanProofToken(request: NextRequest): string | null {
  const raw = request.headers.get(SELLER_PLAN_PROOF_HEADER);
  if (typeof raw === "string" && /^[0-9a-f]{64}$/.test(raw)) return raw;
  return null;
}

/** Read-only grant status for /sellers/plan. Does not settle. */
export async function handleSellerPlanGrantStatus(request: NextRequest, deps: SellerPlanDeps): Promise<NextResponse> {
  const read = readHost(request);
  if ("error" in read) return json({ error: "host_invalid" }, 400, grantStatusCache);
  if (!read.host) return json({ error: "host_required" }, 400, grantStatusCache);
  try {
    const token = readSellerPlanProofToken(request);
    const holdsProof = Boolean(token && (await deps.store.proofMatches(read.host, sellerPlanTokenHash(token))));
    if (token && !holdsProof && (await deps.store.proofBindingMissing(read.host))) {
      return json({ host: read.host, error: "seller_plan_proof_reissue_required" }, 200, grantStatusCache);
    }
    if (!holdsProof) {
      const loaded = await loadQuote(deps.store, read.host);
      if (!loaded.ok) {
        loaded.response.headers.set("Cache-Control", "no-store");
        loaded.response.headers.set("Vary", "x-vet402-seller-plan-proof");
        return loaded.response;
      }
      return json({ host: read.host, amountAtomic: loaded.quote.amountAtomic }, 200, grantStatusCache);
    }
    const grant = await deps.store.grantForHost(read.host);
    const nowMs = nowOf(deps);
    const active = Boolean(grant && grantIsActive(grant.periodEnd, nowMs));
    return json({ host: read.host, active }, 200, grantStatusCache);
  } catch (error) {
    if (isMissingSchemaError(error)) {
      const response = notReady();
      response.headers.set("Vary", "x-vet402-seller-plan-proof");
      return response;
    }
    throw error;
  }
}

export async function handleSellerPlanProof(
  request: NextRequest,
  deps: SellerPlanDeps,
  input: { host: string },
): Promise<NextResponse> {
  const limited = await proofLimited(request, deps, "issue");
  if (limited) return limited;
  const host = parseSellerHostParam(input.host);
  if (!host) return json({ error: "host_invalid", charged: false }, 400);
  const issued = await issueSellerPlanChallenge(deps.store, host, nowOf(deps));
  return json({ host, token: issued.token, well_known_url: issued.wellKnownUrl, expires_at: issued.expiresAt }, 200);
}

export async function handleSellerPlanProofConfirm(
  request: NextRequest,
  deps: SellerPlanDeps,
  input: { host: string },
): Promise<NextResponse> {
  const limited = await proofLimited(request, deps, "confirm");
  if (limited) return limited;
  const host = parseSellerHostParam(input.host);
  if (!host) return json({ error: "host_invalid", charged: false }, 400);
  const ok = await confirmSellerPlanChallenge(deps.store, host, nowOf(deps), deps.fetchImpl ?? sellerPlanSafeFetch);
  if (!ok) return json({ error: "host_not_proven", charged: false, detail: HOST_NOT_PROVEN_DETAIL }, 403);
  return json({ ok: true, host }, 200);
}
