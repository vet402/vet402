import { type FindAndPaySource } from "../find-and-pay.js";
import { type SellerRequest } from "../seller-request.js";
import type { Candidate } from "../until-delivered/plan.js";
import type { ValidatedOneApprovalTerms } from "./types.js";
/**
 * The shops for a goal: one free vet402 search, then the live 402 of each listed shop, read without paying.
 * Price and payee come from the live 402, and a shop whose payee is not the one vet402 lists is left out.
 * It throws `find_unreadable` when the search cannot be read, which is different from finding no shop.
 */
export declare function candidatesFromFind(input: {
    fetch: typeof globalThis.fetch;
    baseUrl?: string;
    query: FindAndPaySource;
    request: SellerRequest;
    terms: ValidatedOneApprovalTerms;
    maxPerCallUnits: string;
}): () => Promise<readonly Candidate[]>;
