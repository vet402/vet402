export type Secret = {
    privateKey: `0x${string}`;
    address: `0x${string}`;
    words: string | null;
};
export type ParsedSecret = {
    ok: true;
    secret: Secret;
} | {
    ok: false;
    message: string;
};
export declare function newSecret(): Promise<Secret>;
/** The address of a key, or null when it is not a key. */
export declare function addressOfKey(privateKey: string): Promise<`0x${string}` | null>;
export declare function parseSecret(text: string): Promise<ParsedSecret>;
