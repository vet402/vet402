/**
 * Seller-side L0 lint: one unpaid request to the seller URL. No payment, no call to vet402, no ledger write.
 * Mirrors observatory L0 probe rules closely enough for pre-deploy CI (packages/sdk seller CI).
 */
export declare const SELLER_LINT_BODY_CAP_BYTES: number;
export declare const SELLER_LINT_TIMEOUT_MS = 10000;
export type SellerLintDeclaration = {
    method?: string;
    payTo?: string;
    network?: string;
    priceAmount?: string;
    priceAsset?: string;
};
export type SellerLintOptions = {
    url: string;
    declare?: SellerLintDeclaration;
    fetch?: typeof fetch;
    timeoutMs?: number;
    now?: () => Date;
};
export type SellerLintDialect = "v1" | "v2" | "both" | "unpayable" | null;
export type SellerLintResult = {
    url: string;
    method: string;
    verdict: "pass" | "fail" | "unverified";
    reasonCodes: string[];
    httpStatus: number | null;
    failReason: string | null;
    dialect: SellerLintDialect;
    observedAt: string;
};
export declare function sellerLintReasonCodes(verdict: "pass" | "fail" | "unverified", failReason: string | null): string[];
export declare function sellerLintExitCode(r: Pick<SellerLintResult, "verdict">): number;
/** Unpaid L0 lint of a seller URL. Never contacts vet402.com. */
export declare function sellerLint(opts: SellerLintOptions): Promise<SellerLintResult>;
