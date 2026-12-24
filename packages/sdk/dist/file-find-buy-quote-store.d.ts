import { type FindBuySource } from "./find-buy-job.js";
export declare const QUOTE_TTL_MS: number;
export type FindBuyQuoteSelected = {
    url: string;
    host: string;
    amountMicros: string;
    payTo: string;
    network: string;
    asset: string;
};
export type FindBuyQuoteFile = {
    version: 1;
    quoteId: string;
    jobFingerprint: string;
    jobKey: string;
    payer: string;
    source: {
        kind: "q" | "url";
        value: string;
    };
    createdAtMs: number;
    expiresAtMs: number;
    consumed: boolean;
    selected: FindBuyQuoteSelected | null;
};
export declare function parseFindBuyQuoteFile(raw: unknown): FindBuyQuoteFile | null;
export declare function validateQuoteId(id: string): boolean;
export type FindBuyQuoteStore = {
    write(quote: FindBuyQuoteFile): Promise<void>;
    read(quoteId: string): Promise<FindBuyQuoteFile | null>;
    markConsumed(quoteId: string): Promise<boolean>;
    claimForBuy(quoteId: string): Promise<FindBuyQuoteFile | null>;
    commitConsumed(quoteId: string): Promise<void>;
    abortClaim(quoteId: string): Promise<void>;
};
export declare function createFindBuyQuoteStore(spendDir: string): FindBuyQuoteStore;
export declare function quoteMatchesJob(quote: FindBuyQuoteFile, payer: string, source: FindBuySource): boolean;
