// ============================================================
// 探す→承認リンクを1手で（J2 #5・2026-12-22）。
//
// request_payment_approval に url の代わりに query を渡すと、find_x402_sellers と同じ順位の結果から
// 頼まれた網（省略は Base）の出品を上から順に試し、最初に承認を開けた1件の approval_url を返す。
// 各候補は url を渡したときと同じ requestPaymentApproval を通る（ALLOW・生の 402 と verified_terms の一致・
// 5 USDC・エージェントの max_amount_usd・利用者の approval_max_usd）。関門は足すだけで、外す物は無い。
// 生の 402 を読む回数は FROM_QUERY_MAX_TRIES までに抑える。
// お金の流れ（誰に・いくら・どのチェーン）は変えない。人が承認ページで見て署名するまで何も払われない。
// ============================================================
import { canonicalNetwork } from "@/lib/diagnose/assets";
import type { FindSellersOutput } from "@/lib/mcp/schemas";
import { APPROVAL_MAX_AMOUNT_ATOMIC } from "./constants";
import { APPROVAL_BASE, type ApprovalChain } from "./networks";
import { approvalNetworkOf, USER_CAP_REFUSAL, type RequestPaymentApprovalInput, type RequestPaymentApprovalResult } from "./request";
import { usdNumberToAtomicFloor, type UserApprovalCap } from "./user-cap";

export const FROM_QUERY_MAX_TRIES = 3;

export type ApprovalFromQueryInput = {
  query: string;
  /** url の道と同じ決まり（approvalNetworkOf）。扱わない網は unsupported_network で断る。 */
  network?: string;
  /** find の結果は method を持たないので GET の出品だけを試す。GET 以外は断る（黙って無視しない）。 */
  method?: string;
  max_amount_usd?: number;
  agent_purpose?: string;
  user_cap?: UserApprovalCap;
};

export type ApprovalFromQueryDeps = {
  /** pay は Base 以外の時だけ渡る。網と資産の両方を必ず持つ（片方だけだと find は missing_pay_asset で断る）。 */
  find: (query: string, pay?: { pay_network: string; pay_asset: "USDC" }) => Promise<FindSellersOutput | string>;
  request: (input: RequestPaymentApprovalInput) => Promise<RequestPaymentApprovalResult>;
};

export type ApprovalTried = { url: string; codes: string[] };

export type ApprovalFromQueryResult =
  | (Extract<RequestPaymentApprovalResult, { ok: true }> & {
      found: { query: string; url: string; rank: number; tried: ApprovalTried[] };
    })
  | { ok: false; refused: true; reason: string; codes: string[]; tried?: ApprovalTried[] };

/** 候補を先に絞る上限（6 桁 USDC 単位）。本当の判定は requestPaymentApproval が生の 402 で行う。 */
function prefilterCapAtomic(input: ApprovalFromQueryInput): bigint {
  let cap = BigInt(APPROVAL_MAX_AMOUNT_ATOMIC);
  const agent = input.max_amount_usd;
  if (agent !== undefined && Number.isFinite(agent) && agent > 0) {
    const a = usdNumberToAtomicFloor(Math.min(agent, 5));
    if (a < cap) cap = a;
  }
  if (input.user_cap?.kind === "cap" && input.user_cap.atomic < cap) cap = input.user_cap.atomic;
  return cap;
}

type FoundSeller = FindSellersOutput["sellers"][number];

/**
 * この網で払える出品か、払えるならその値段（6 桁 USDC 単位。分からなければ null）。
 * Base は今までどおり出品の行で見る。ほかの網は pay_with の accept で見る（行の network と price_usd は、出品の先頭の網の物）。
 */
function offerOn(seller: FoundSeller, chain: ApprovalChain): { atomic: bigint | null } | null {
  if (chain.caip2 === APPROVAL_BASE.caip2) {
    if (seller.network === null || canonicalNetwork(seller.network) !== chain.caip2) return null;
    return { atomic: seller.price_usd === null ? null : BigInt(Math.round(seller.price_usd * 1_000_000)) };
  }
  const accept = seller.pay_with?.accept;
  if (!accept || canonicalNetwork(accept.network) !== chain.caip2 || accept.asset.toLowerCase() !== chain.usdc.toLowerCase()) return null;
  return { atomic: accept.amount !== null && /^[0-9]{1,78}$/.test(accept.amount) ? BigInt(accept.amount) : null };
}

export async function requestApprovalFromQuery(
  input: ApprovalFromQueryInput,
  deps: ApprovalFromQueryDeps,
): Promise<ApprovalFromQueryResult> {
  if (input.user_cap?.kind === "invalid") return USER_CAP_REFUSAL.invalid;
  const net = approvalNetworkOf(input.network);
  if (!net.ok) return net;
  const { chain } = net;
  const onBase = chain.caip2 === APPROVAL_BASE.caip2;
  if (input.method !== undefined && input.method.toUpperCase() !== "GET") {
    return {
      ok: false,
      refused: true,
      reason: "With query, vet402 tries GET listings only. Pass url and method to approve a POST listing.",
      codes: ["unsupported_method_for_query"],
    };
  }
  const query = input.query.trim();
  const found = await (onBase ? deps.find(query) : deps.find(query, { pay_network: chain.caip2, pay_asset: "USDC" }));
  if (typeof found === "string") {
    return { ok: false, refused: true, reason: "find_x402_sellers did not accept this query.", codes: [found] };
  }
  const cap = prefilterCapAtomic(input);
  const candidates = found.sellers
    .map((s, i) => ({ seller: s, rank: i + 1 }))
    .filter(({ seller }) => {
      const offer = offerOn(seller, chain);
      return offer !== null && (offer.atomic === null || offer.atomic <= cap);
    })
    .slice(0, FROM_QUERY_MAX_TRIES);

  const tried: ApprovalTried[] = [];
  for (const { seller, rank } of candidates) {
    const out = await deps.request({
      url: seller.url,
      // 渡さないと、候補は Base の承認として開く。
      ...(onBase ? {} : { network: chain.caip2 }),
      ...(input.max_amount_usd !== undefined ? { max_amount_usd: input.max_amount_usd } : {}),
      ...(input.agent_purpose !== undefined ? { agent_purpose: input.agent_purpose } : {}),
      ...(input.user_cap ? { user_cap: input.user_cap } : {}),
    });
    if (out.ok) {
      return { ...out, found: { query, url: seller.url, rank, tried } };
    }
    tried.push({ url: seller.url, codes: out.codes });
    // 利用者の上限が読めないときは、どの候補でも同じなので続けない。
    if (out.codes.includes("invalid_user_approval_cap")) break;
  }
  return {
    ok: false,
    refused: true,
    reason:
      candidates.length === 0
        ? `find_x402_sellers returned no ${chain.label} seller within the approval cap for this query.`
        : `No seller from find_x402_sellers for this query could open a ${chain.label} USDC approval.`,
    codes: ["no_approvable_seller"],
    tried,
  };
}
