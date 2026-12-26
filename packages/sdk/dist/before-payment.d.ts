export type Vet402PaymentPolicy = "allow" | "refuse";
export type Vet402BeforePaymentHookOptions = {
    /** "allow" (default): a URL vet402 does not list does not stop the signature. "refuse": it does. */
    onUnknown?: Vet402PaymentPolicy;
    /** "allow" (default): a vet402 read that fails does not stop the signature. "refuse": it does. */
    onLookupError?: Vet402PaymentPolicy;
    apiBase?: string;
    /** Sent as `Authorization: Bearer …` on the presign request only. Omitted means no header. */
    apiKey?: string;
    fetch?: typeof fetch;
    /** Stops the presign read. When it fires, the hook throws the signal's reason. */
    signal?: AbortSignal;
};
export type Vet402BeforePaymentSelectedRequirements = {
    payTo?: string | null;
    network?: string | null;
    scheme?: string | null;
    asset?: string | null;
    amount?: string | null;
    maxAmountRequired?: string | null;
};
export type Vet402BeforePaymentContext = {
    paymentRequired?: unknown;
    selectedRequirements?: Vet402BeforePaymentSelectedRequirements | null;
};
export type Vet402BeforePaymentDecision = {
    abort: true;
    reason: string;
};
export declare function vet402BeforePaymentHook(options?: Vet402BeforePaymentHookOptions): (ctx: Vet402BeforePaymentContext) => Promise<Vet402BeforePaymentDecision | undefined>;
/**
 * False means do not sign. The MCP client does not say which accept it will pay, so terms allow
 * the signature only when every accept has `terms_match: true`. A mix is false.
 */
export declare function vet402OnPaymentRequested(options?: Vet402BeforePaymentHookOptions): (ctx: {
    paymentRequired?: unknown;
}) => Promise<boolean>;
