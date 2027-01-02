import { type UnboughtGate, type UnboughtSellers } from "./unbought-sellers.js";
export type Vet402PaymentPolicy = "allow" | "refuse";
export type Vet402BeforePaymentHookOptions = {
    /** "allow" (default): a URL vet402 does not list or cannot look up does not stop the signature. "refuse": it does. */
    onUnknown?: Vet402PaymentPolicy;
    /** "allow" (default): a vet402 read that fails does not stop the signature. "refuse": it does. */
    onLookupError?: Vet402PaymentPolicy;
    /**
     * A limit for payments that vet402's record does not confirm. Set it on one hook of a client. With it, a listed seller
     * that vet402 has not bought from yet can be paid inside the limit, and unlisted URLs and failed reads count toward it.
     */
    unboughtSellers?: UnboughtSellers;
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
/** vet402 lists https URLs of at most 2048 characters, without a user name or password. */
export declare function isListableUrl(url: string): boolean;
export type PresignSettings = {
    onUnknown: Vet402PaymentPolicy;
    onLookupError: Vet402PaymentPolicy;
    apiBase: string;
    apiKey: string | undefined;
    fetchImpl: typeof fetch;
    signal: AbortSignal | undefined;
    unbought: UnboughtGate | null;
};
export declare function presignSettings(options: Vet402BeforePaymentHookOptions): PresignSettings;
export declare function throwIfAborted(signal: AbortSignal | undefined): void;
/** What a URL that is not looked up means for the signature. */
export declare function notLookedUp(settings: PresignSettings, code: string): Vet402BeforePaymentDecision | undefined;
export type PresignOutcome = {
    decision: Vet402BeforePaymentDecision | undefined;
    /** vet402 answered that it has no listing for the URL (or for the URL on this network). */
    unlisted: boolean;
    /** vet402 has a record of the URL, and the selected accept matches it. */
    termsMatched: boolean;
    /** The payment passed because the record confirms it. Any other payment that passes counts toward `unboughtSellers`. */
    confirmed: boolean;
};
/** The last step of a hook, when everything else is decided: one call, one payment, one reservation. */
export declare function withinUnboughtLimit(settings: PresignSettings, ctx: Vet402BeforePaymentContext, outcome: Pick<PresignOutcome, "decision" | "confirmed">): Promise<Vet402BeforePaymentDecision | undefined>;
export declare function fitsPresign(challenge: unknown): boolean;
/** The payment terms alone: of the accept the client selected, or of every accept when it did not say which one it pays. */
export declare function termsOf(paymentRequired: unknown, selected: unknown): unknown;
export declare function termsTooLarge(): Vet402BeforePaymentDecision;
/**
 * The answer of POST /check/presign for one 402. `url` null: presign takes the URL from the challenge.
 *
 * The seller writes the 402, so a 402 that vet402 cannot read is not the same as a vet402 that cannot be read. When the
 * first read brings no verdict, the URL is asked for alone: BLOCK stops, and when that read works while the terms still
 * cannot be read, the payment stops. `onLookupError` decides only when vet402 does not answer for the URL either.
 */
export declare function readPresign(settings: PresignSettings, challenge: unknown, url: string | null, selected: Vet402BeforePaymentSelectedRequirements | null | undefined): Promise<PresignOutcome>;
/** Looks up the URL written in the 402. `vet402BeforeSign` looks up the URL the caller called. */
export declare function vet402BeforePaymentHook(options?: Vet402BeforePaymentHookOptions): (ctx: Vet402BeforePaymentContext) => Promise<Vet402BeforePaymentDecision | undefined>;
/**
 * False means do not sign. The MCP client does not say which accept it will pay, so terms allow
 * the signature only when every accept has `terms_match: true`. A mix is false. With `unboughtSellers`, a payment that
 * counts toward the limit needs a 402 with one accept.
 */
export declare function vet402OnPaymentRequested(options?: Vet402BeforePaymentHookOptions): (ctx: {
    paymentRequired?: unknown;
}) => Promise<boolean>;
