export type FindBuySource = {
    q: string;
    url?: undefined;
} | {
    url: string;
    q?: undefined;
};
export declare function normalizeFindBuySource(source: FindBuySource): {
    kind: "q" | "url";
    value: string;
};
/**
 * The last word is part of the name of the job, not the chain of the payment. It stays "base" on every chain: the same
 * job is one purchase wherever it is paid, and a name per chain would make two of it. Rows on disk carry this key too.
 */
export declare function findBuyJobMaterial(payer: string, source: FindBuySource): string;
export declare function findBuyJobKeySha256(payer: string, source: FindBuySource): Promise<string>;
export declare function jobFingerprintFromKey(jobKeyHex: string): string;
