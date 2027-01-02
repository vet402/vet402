import { type SellerRequest } from "../seller-request.js";
import { type PayerAccount } from "../x402-pay.js";
import type { Job, JobSeller } from "./run.js";
import type { ValidatedOneApprovalTerms } from "./types.js";
/**
 * Pays one shop over x402 with one EIP-3009 signature. Until that signature exists the answer is `rejected_before_send`.
 * From then on it is `settled` only when the shop answered 2xx other than 202 and named a transaction on this network, and `unknown` in every other case.
 * `onAnswer` gets the response to the paid request, which holds what was bought. It runs before `pay` returns, and its error changes nothing.
 */
export declare function sellerOf(input: {
    account: PayerAccount;
    fetch: typeof globalThis.fetch;
    terms: ValidatedOneApprovalTerms;
    request: SellerRequest;
    onAnswer?: (job: Job, response: Response) => Promise<void>;
}): JobSeller;
