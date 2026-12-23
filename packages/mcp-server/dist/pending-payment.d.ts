/** Solana recent blockhash validity (seconds) used when FAILED leaves a live authorization. */
export declare const SOLANA_LIVE_AUTH_SECONDS = 90;
export declare function hasLiveAuthorization(resource: string): boolean;
/** The live payment: the URL it was signed for, and whether the chain already showed it as paid. Null when none, or in progress. */
export declare function liveAuthorization(resource: string): {
    resource: string;
    body: string;
    settled: boolean;
} | null;
/** An unresolved or unanswered payment for this URL, by the URL alone. For a call that is refused before the listing is known. */
export declare function livePaymentForUrl(same: (url: string) => boolean): {
    settled: boolean;
    nonce: string;
} | null;
export declare function markPendingAuthorization(resource: string): void;
export declare function clearPendingAuthorization(resource: string): void;
export declare function rememberLiveAuthorization(resource: string, validBefore: number, nonce: string, url?: string, settled?: boolean, body?: string): void;
export declare function clearLiveAuthorization(resource: string): void;
