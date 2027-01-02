export type Offer = {
    canonical_id: string;
    url: string;
    network: string;
    asset: string;
    pay_to: string;
};
export type Binding = {
    kind: "host" | "erc8004";
    canonical_id: string;
    url: string;
    network: string;
    asset: string;
    pay_to: string;
    content_hash: string;
};
export type RecheckFailReason = "binding_unreadable" | "payee_changed" | "binding_changed";
export declare function contentHash(offer: Pick<Offer, "canonical_id" | "url" | "network" | "asset" | "pay_to">): string;
export declare const addrEq: (a: string, b: string) => boolean;
/** The host of an https URL that a URL parser reads exactly as written, on the default port. Anything else is null. */
export declare function httpsHost(url: string): string | null;
/** Why an offer cannot be used: there is none, its URL is not plain https, or a field is wrong. */
export type OfferProblem = "absent" | "url" | "fields";
/** Reads each field once into a plain object. */
export declare function inspectOffer(raw: unknown): Offer | OfferProblem;
export declare function readOffer(raw: unknown): Offer | null;
/** Reads the offer again right before paying. Any difference from the locked binding stops the payment. */
export declare function recheck(rawBinding: unknown, rawLive: unknown): {
    ok: true;
} | {
    ok: false;
    reason: RecheckFailReason;
};
