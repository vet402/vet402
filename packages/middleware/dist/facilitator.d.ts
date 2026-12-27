export type Recommendation = "ALLOW" | "WARN" | "BLOCK";
/** The fields this wrapper reads from x402 PaymentRequirements (v1 and v2). */
export type PaymentRequirementsLike = {
    resource?: unknown;
    payTo?: unknown;
    network?: unknown;
};
export type FacilitatorMode = "observe" | "enforce";
export type FacilitatorFailMode = "open" | "closed";
export type FacilitatorCheckResult = {
    /** checked: vet402 answered. unreadable: no usable answer. skipped: no https resource URL to look up. */
    outcome: "checked" | "unreadable" | "skipped";
    recommendation: Recommendation | null;
    /** True when vet402 has no listing for this URL. */
    notInCatalog: boolean;
    /**
     * true: the requirement's payTo is one vet402 paid and confirmed delivery to on this network.
     * false: vet402 has verified recipients for this network and this payTo is not one of them.
     * null: vet402 has no verified recipient for this network, or the network is unknown.
     */
    payToVerified: boolean | null;
    /**
     * "network_unknown": the requirement names a network this wrapper cannot turn into CAIP-2, so payTo was not checked
     * and `payToVerified` is null. Null in every other case.
     */
    payToReason: "network_unknown" | null;
    /** Would this result be refused under mode "enforce"? Computed in both modes. */
    wouldBlock: boolean;
    reason: string;
    resource: string | null;
    latencyMs: number;
};
export type FacilitatorGateConfig = {
    /** Base URL including the version segment, e.g. https://vet402.com/api/v1 */
    apiUrl: string;
    apiKey: string;
    /** Default "observe". */
    mode?: FacilitatorMode;
    /** Default "open". */
    failMode?: FacilitatorFailMode;
    /** Default 150. */
    timeoutMs?: number;
    /** Recommendations refused under "enforce". Default ["BLOCK"]. */
    blockOn?: Recommendation[];
    /** Also refuse under "enforce" when payTo is not among vet402's verified recipients. Default false. */
    blockOnPayToMismatch?: boolean;
    /** Called once per lookup with the result. Errors thrown here are swallowed. */
    onResult?: (result: FacilitatorCheckResult, requirements: PaymentRequirementsLike) => void;
    /** Seconds a result is reused for the same (resource, network) between verify and settle. Default 60. 0 disables. */
    cacheSeconds?: number;
    fetch?: (url: string, init?: {
        headers?: Record<string, string>;
        signal?: AbortSignal;
    }) => Promise<{
        ok: boolean;
        status: number;
        json(): Promise<unknown>;
    }>;
    now?: () => number;
};
export type FacilitatorGate = {
    /**
     * x402 v1 carries the seller URL in requirements.resource; v2 carries it in
     * payload.resource.url. Pass the payload so both are read.
     */
    check(requirements: PaymentRequirementsLike, payload?: unknown): Promise<FacilitatorCheckResult>;
};
/** Seller URL from v1 requirements.resource or v2 payload.resource.url. */
export declare function resourceUrlOf(requirements: PaymentRequirementsLike, payload?: unknown): string | null;
/** CAIP-2 of a network name or id. Null when the name is not known. */
export declare function toCaip2(network: unknown): string | null;
export declare function createFacilitatorGate(config: FacilitatorGateConfig): FacilitatorGate;
/** Anything with x402 facilitator verify/settle methods (payload first, requirements second). */
export type FacilitatorLike<P, R extends PaymentRequirementsLike, V, S> = {
    verify(payload: P, requirements: R): Promise<V>;
    settle(payload: P, requirements: R): Promise<S>;
};
export declare const VET402_INVALID_REASON = "vet402_blocked";
/**
 * Wrap a facilitator. Returns an object with the same verify/settle signatures.
 * observe: answers are untouched and nothing waits for vet402. enforce: a verify the facilitator accepted is
 * turned into { isValid: false, invalidReason: "vet402_blocked" }, and settle
 * returns { success: false, errorReason: "vet402_blocked", transaction: "",
 * network } without calling the facilitator — only when the result's wouldBlock is true.
 */
export declare function withVet402<P, R extends PaymentRequirementsLike, V extends {
    isValid: boolean;
}, S extends {
    success: boolean;
}>(facilitator: FacilitatorLike<P, R, V, S>, config: FacilitatorGateConfig): FacilitatorLike<P, R, V, S>;
