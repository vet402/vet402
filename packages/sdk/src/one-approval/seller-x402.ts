import { CHAIN_PROFILES } from "../chain-profile.js";
import { decodePaymentRequired } from "../safe-pay-delivery.js";
import { assertSellerRequest, readChallengeHeader, sellerRequestInit, type SellerRequest } from "../seller-request.js";
import { canonicalListingNetwork } from "../terms-match.js";
import { type PayerAccount, type X402Accept, assertHttpsSellerResource, encodePaymentHeader, parseSettlementResponse, settlementConfirmed, signX402Payment } from "../x402-pay.js";
import type { Job, JobSeller } from "./run.js";
import type { ValidatedOneApprovalTerms } from "./types.js";

const CHALLENGE_MS = 5_000;
const SELLER_MS = 15_000;
const SIGNATURE_SEC = 60;
/** A signature that ends sooner than this can expire before the shop settles it. */
const MIN_SIGNATURE_SEC = 10;

const same = (a: unknown, b: string): boolean => typeof a === "string" && a.toLowerCase() === b.toLowerCase();

/** The first offer that asks exactly this amount of this token on this network for this payee. */
function offerFor(header: string | null, job: Job, network: string, asset: string): { accept: X402Accept; x402Version: 1 | 2 } | null {
  const challenge = decodePaymentRequired(header);
  const x402Version = challenge?.x402Version;
  if ((x402Version !== 1 && x402Version !== 2) || !Array.isArray(challenge?.accepts)) return null;
  const accept = (challenge.accepts as unknown[]).find((raw) => {
    if (typeof raw !== "object" || raw === null) return false;
    const o = raw as Record<string, unknown>;
    return o.scheme === "exact" && typeof o.network === "string" && canonicalListingNetwork(o.network) === network &&
      (x402Version === 1 ? o.maxAmountRequired : o.amount) === String(job.units) && same(o.asset, asset) && same(o.payTo, job.pay_to);
  });
  return accept ? { accept: accept as X402Accept, x402Version } : null;
}

/**
 * Pays one shop over x402 with one EIP-3009 signature. Until that signature exists the answer is `rejected_before_send`.
 * From then on it is `settled` only when the shop answered 2xx other than 202 and named a transaction on this network, and `unknown` in every other case.
 * `onAnswer` gets the response to the paid request, which holds what was bought. It runs before `pay` returns, and its error changes nothing.
 */
export function sellerOf(input: {
  account: PayerAccount;
  fetch: typeof globalThis.fetch;
  terms: ValidatedOneApprovalTerms;
  request: SellerRequest;
  onAnswer?: (job: Job, response: Response) => Promise<void>;
}): JobSeller {
  const { account, fetch, request, onAnswer } = input;
  const terms = { ...input.terms }; // What is changed outside later does not reach a signature.
  const profile = Object.values(CHAIN_PROFILES).find((p) => p.chainId === terms.chain_id);
  if (!profile || !same(terms.token, profile.asset)) throw new Error("unsupported_token");
  if (!same(account.address, terms.spender)) throw new Error("account_is_not_the_spender");
  assertSellerRequest(request);

  const sign = async (job: Job) => {
    assertHttpsSellerResource(job.url);
    const probe = await fetch(job.url, { ...(sellerRequestInit(request) as RequestInit), redirect: "error", signal: AbortSignal.timeout(SELLER_MS) });
    const offer = probe.status === 402 ? offerFor(await readChallengeHeader(probe, CHALLENGE_MS), job, profile.network, profile.asset) : null;
    if (offer === null) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    const validBefore = Math.min(Math.floor(terms.expires_at_ms / 1000), nowSec + SIGNATURE_SEC);
    if (validBefore - nowSec < MIN_SIGNATURE_SEC) return null;
    const nonce = `0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex")}`;
    const authorization = { from: account.address, to: job.pay_to, value: String(job.units), validAfter: "0", validBefore: String(validBefore), nonce };
    const { accept, x402Version } = offer;
    const { signature } = await signX402Payment({ account, accept, authorization, chainId: profile.chainId, profile });
    const header = encodePaymentHeader({ x402Version, accept, payload: { signature, authorization }, resourceUrl: job.url, rawAccept: accept as unknown as Record<string, unknown> });
    return sellerRequestInit(request, header) as RequestInit;
  };

  return {
    async pay(asked) {
      const job = { ...asked };
      let paidRequest: RequestInit | null;
      try {
        paidRequest = await sign(job);
      } catch {
        paidRequest = null; // Nothing that was signed left this function.
      }
      if (paidRequest === null) return { state: "rejected_before_send" };
      try {
        const answer = await fetch(job.url, { ...paidRequest, redirect: "error", signal: AbortSignal.timeout(SELLER_MS) });
        const settlement = parseSettlementResponse(answer.headers);
        await onAnswer?.(job, answer).catch(() => undefined);
        const tx = settlement?.transaction;
        const here = typeof settlement?.network === "string" && canonicalListingNetwork(settlement.network) === profile.network;
        if (settlementConfirmed(settlement, answer.status) && here && typeof tx === "string" && /^0x[0-9a-fA-F]{64}$/.test(tx)) return { state: "settled", ref: tx };
      } catch {
        // The payment may have gone out.
      }
      return { state: "unknown" };
    },
  };
}
