export type Vet402PaymentPolicy = "allow" | "refuse";
export type Vet402BeforePaymentHookOptions = {
    /** "allow" (default): a URL vet402 does not list does not stop the signature. "refuse": it does. */
    onUnknown?: Vet402PaymentPolicy;
    /** "allow" (default): a vet402 read that fails does not stop the signature. "refuse": it does. */
    onLookupError?: Vet402PaymentPolicy;
    apiBase?: string;
    fetch?: typeof fetch;
    /** Stops the presign read. When it fires, the hook throws the signal's reason. */
    signal?: AbortSignal;
};
export type Vet402BeforePaymentContext = {
    paymentRequired?: unknown;
    selectedRequirements?: {
        payTo?: string | null;
    } | null;
};
export type Vet402BeforePaymentDecision = {
    abort: true;
    reason: string;
};
export declare function vet402BeforePaymentHook(options?: Vet402BeforePaymentHookOptions): (ctx: Vet402BeforePaymentContext) => Promise<Vet402BeforePaymentDecision | undefined>;
/** False means do not sign. True means the same check as {@link vet402BeforePaymentHook} allowed it. */
export declare function vet402OnPaymentRequested(options?: Vet402BeforePaymentHookOptions): (ctx: {
    paymentRequired?: unknown;
}) => Promise<boolean>;
