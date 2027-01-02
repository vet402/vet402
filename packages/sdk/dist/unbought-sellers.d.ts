export type UnboughtSellersLedger = {
    /** Adds `amount` when the total stays at or under `maxTotal`. True: added. Anything else stops the payment. */
    reserve(amount: bigint, maxTotal: bigint): Promise<boolean>;
};
/** Amounts are decimal strings in the smallest unit of the asset. */
export type UnboughtSellers = {
    network: string;
    asset: string;
    maxPerPayment: string;
    maxTotal: string;
    /** Without one, the total lives as long as the hook. */
    ledger?: UnboughtSellersLedger;
    /** Called after the reservation. When it throws, nothing is signed. */
    onAllowed?: (payment: {
        network: string;
        asset: string;
        amount: string;
        payTo: string;
    }) => void | Promise<void>;
};
type Stop = {
    abort: true;
    reason: string;
};
type Row = Record<string, unknown>;
/** Listed, not bought yet, no other reason, and the paid option differs from the record only in an amount that was not compared. */
export declare function isUnboughtListing(body: Row, paidRows: readonly Row[]): boolean;
/** Reserves one payment. `selected`: the option being paid. Without it the 402 has to have one option. */
export type UnboughtGate = (paymentRequired: unknown, selected: unknown) => Promise<Stop | undefined>;
/** Throws on a setting that is missing or unreadable, so that no default takes its place. */
export declare function unboughtGate(options: UnboughtSellers | undefined): UnboughtGate | null;
export {};
