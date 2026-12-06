export declare const SAFE_PAY_BODY_PREVIEW_CHARS = 4000;
export type SafePaySigner = {
    address: string;
    signTypedData: (typedData: {
        domain: Record<string, unknown>;
        types: Record<string, {
            name: string;
            type: string;
        }[]>;
        primaryType: string;
        message: Record<string, unknown>;
    }) => Promise<string>;
};
export type SafePayToolInput = {
    url: string;
    method?: "GET" | "POST";
    body?: string;
    contentType?: string;
    maxUsd?: number;
    fallback?: "same-use" | "off";
    maxAttempts?: number;
};
export type SafePayToolDeps = {
    env: Record<string, string | undefined>;
    /** Null when no payer is configured (no key, a malformed key, or viem missing). */
    signer: SafePaySigner | null;
    /** Loads `@vet402/sdk`. Tests pass a fake. */
    loadSdk?: () => Promise<Record<string, unknown>>;
    fetch?: typeof fetch;
};
export type SafePayToolOutput = {
    status: string;
    paid: boolean;
    final_url: string | null;
    spent_usd: number;
    max_usd: number;
    attempts: unknown[];
    alternatives: unknown[];
    delivery: unknown;
    receipt: unknown;
    refund_request: unknown;
    reason_codes: string[];
    response: {
        status: number;
        content_type: string | null;
        body_preview: string;
        truncated: boolean;
    } | null;
    summary: string;
};
export declare function runSafePayTool(input: SafePayToolInput, deps: SafePayToolDeps): Promise<SafePayToolOutput>;
