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
export declare function findBuyJobMaterial(payer: string, source: FindBuySource): string;
export declare function findBuyJobKeySha256(payer: string, source: FindBuySource): Promise<string>;
export declare function jobFingerprintFromKey(jobKeyHex: string): string;
