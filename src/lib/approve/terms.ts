import { canonicalNetwork, pinnedAssetFor, usdAtomic } from "@/lib/diagnose/assets";
import type { ParsedAccept } from "@/lib/diagnose/parse";
import { declaredPayTosFor, evmChainFor } from "@/lib/observatory/x402-payer";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import {
  matchDeclaredPayTerms,
  normalizeAccept,
  type TermsAccept,
} from "../../../packages/sdk/src/terms-match";
import { APPROVAL_ACCEPT_MAX_BYTES, APPROVAL_MAX_AMOUNT_ATOMIC } from "./constants";
import { APPROVAL_BASE, approvalChainFor, type ApprovalChain } from "./networks";
import { usdNumberToAtomicFloor } from "./user-cap";

export type ApprovalTermsOk = {
  accept: TermsAccept;
  amount: string;
  payTo: string;
  asset: string;
  network: string;
  resource: Record<string, unknown> | null;
  x402Version: 1 | 2;
};

export type ApprovalTermsRefusal = {
  reason: string;
  codes: string[];
};

function ledgerAmountForAccept(accept: TermsAccept): string | null {
  const pin = pinnedAssetFor(accept.network, accept.asset);
  if (!pin) return null;
  const usd = usdAtomic(accept.amount, pin.decimals);
  return usd;
}

/**
 * 承認ページが署名できる、頼まれた網の USDC の accept を1つ選ぶ。
 * - 標準の v2 の売り手（@x402/core）は、ヘッダの accepted を自分の 402 と欄ごとに比べ、1つでも欠けると
 *   "No matching payment requirements" で断る。だから検査に使う値とは別に、書かれたままの写し（asWritten）も持つ。
 * - Permit2 の accept や、名前・版が USDC と違う accept は、承認ページの署名（EIP-3009）では払えないので選ばない。
 *   判定は vet402 自身の支払いと同じ述語。
 */
export function pickBaseAcceptFromParsed(accepts: ParsedAccept[]): TermsAccept | null {
  return pickBasePayable(accepts)?.accept ?? null;
}

/** accept は検査に使う値（署名の中身はここからだけ取る）。asWritten は売り手へ送り返す写し。 */
export type BasePayable = { accept: TermsAccept; x402Version: 1 | 2; asWritten: Record<string, unknown> | null };

/**
 * 行に入れる accepted。v2 は 402 に書かれたまま、v1 のヘッダには accept が載らないので検査済みの欄だけ。
 * 大きすぎる物と、Postgres の jsonb が持てない文字（NUL と対の無いサロゲート）のある物は null（承認を作る前に断る）。
 */
export function acceptedForHeader(payable: BasePayable): Record<string, unknown> | null {
  if (payable.x402Version === 1 || !payable.asWritten) return payable.accept;
  try {
    const text = JSON.stringify(payable.asWritten);
    if (Buffer.byteLength(text, "utf8") > APPROVAL_ACCEPT_MAX_BYTES) return null;
    if (/\\u(?:0000|d[89a-f][0-9a-f]{2})/i.test(text)) return null;
    return payable.asWritten;
  } catch {
    return null;
  }
}

export function pickBasePayable(accepts: ParsedAccept[]): BasePayable | null {
  return pickApprovalPayable(accepts, APPROVAL_BASE);
}

/** Base 以外は x402 v2 だけ（v1 の封筒の網の綴りを確かめていない）。資産・名前・版は、選んだ網の行だけと比べる。 */
export function pickApprovalPayable(accepts: ParsedAccept[], chain: ApprovalChain): BasePayable | null {
  for (const row of accepts) {
    if (canonicalNetwork(row.network) !== chain.caip2) continue;
    if (chain.caip2 !== APPROVAL_BASE.caip2 && row.x402Version === 1) continue;
    const normalized = normalizeAccept({
      scheme: row.scheme,
      network: row.network,
      amount: row.amount,
      asset: row.asset,
      payTo: row.payTo,
      maxTimeoutSeconds: row.maxTimeoutSeconds,
      extra: row.extra ?? undefined,
    });
    if (!normalized || normalized.network !== chain.caip2) continue;
    const pins = evmChainFor(chain.caip2);
    if (!pins || declaredPayTosFor(pins, [normalized]).length === 0) continue;
    return { accept: normalized, x402Version: row.x402Version ?? 2, asWritten: row.asWritten ?? null };
  }
  return null;
}

export function termsFromLiveAndCheck(
  seller: CheckSellerOutput,
  accept: TermsAccept,
  x402Version: 1 | 2,
  resource: Record<string, unknown> | null,
): ApprovalTermsOk | ApprovalTermsRefusal {
  if (seller.not_in_catalog) {
    return { reason: "This URL is not in the vet402 catalog.", codes: ["not_in_catalog"] };
  }
  if (seller.recommendation !== "ALLOW") {
    return {
      reason: `vet402 recommendation is ${seller.recommendation ?? "unknown"}, not ALLOW.`,
      codes: ["recommendation_not_allow"],
    };
  }
  const mismatch = matchDeclaredPayTerms(seller as Parameters<typeof matchDeclaredPayTerms>[0], accept, { network: accept.network }, true);
  if (mismatch !== null && mismatch.length > 0) {
    return {
      reason: `Live 402 terms do not match vet402 verified purchase terms (${mismatch.join(", ")}).`,
      codes: mismatch,
    };
  }
  const ledger = ledgerAmountForAccept(accept);
  if (ledger === null) {
    return { reason: `Live 402 amount is not a pinned USDC accept on ${approvalChainFor(accept.network)?.label ?? "Base"}.`, codes: ["evidence_unavailable"] };
  }
  if (BigInt(ledger) > BigInt(APPROVAL_MAX_AMOUNT_ATOMIC)) {
    return { reason: "Amount is above the per-request approval cap.", codes: ["amount_above_cap"] };
  }
  return {
    accept,
    amount: accept.amount,
    payTo: accept.payTo,
    asset: accept.asset,
    network: accept.network,
    resource,
    x402Version,
  };
}

export function withinOptionalMaxUsd(amountLedger: string, maxUsd: number | undefined): boolean {
  if (maxUsd === undefined) return true;
  if (!Number.isFinite(maxUsd) || maxUsd <= 0) return false;
  const cap = usdNumberToAtomicFloor(Math.min(maxUsd, 5));
  return BigInt(amountLedger) <= cap;
}