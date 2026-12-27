export declare const BEFORE_PAY_MESSAGE_MAX = 200;
export type Vet402BeforePayInput = {
    resource: string;
    signal?: AbortSignal | null;
};
export type Vet402BeforePayOptions = {
    /** HTTP method of the paid call (the hook does not get it). Default "GET". */
    method?: string;
    /** The network the payment is made on, as CAIP-2 or a name such as "base" or "solana". Pass it when you know it. */
    network?: string;
    /** "allow" (default): a vet402 read that fails lets the payment through. "refuse": it throws. */
    onLookupError?: "allow" | "refuse";
    /** Also refuse WARN. Default false (only BLOCK refuses). */
    refuseWarn?: boolean;
    apiBase?: string;
    fetch?: typeof fetch;
};
export declare class Vet402BeforePayRefused extends Error {
    readonly recommendation: "BLOCK" | "WARN" | null;
    readonly reasonCode: string;
    constructor(message: string, recommendation: "BLOCK" | "WARN" | null, reasonCode: string);
}
/** Exported for tests. */
export declare function beforePayMessage(kind: "BLOCK" | "WARN" | "unavailable", reasonCode: string): string;
export declare function vet402BeforePay(options?: Vet402BeforePayOptions): (input: Vet402BeforePayInput) => Promise<void>;
