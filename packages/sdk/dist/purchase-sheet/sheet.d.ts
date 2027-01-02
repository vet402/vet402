export declare const PURCHASE_SHEET_VERSION: 1;
/** The buyer's clock, the clock of vet402 and block times differ by seconds. Block times are whole seconds. */
export declare const CLOCK_SLACK_MS = 30000;
export type SignatureCheck = "valid" | "invalid" | "not_checked";
export type SheetOffer = {
    url: string;
    method: string;
    network: string;
    asset: string;
    pay_to: string;
    amount: string;
    at_ms: number;
};
export type SheetDecision = {
    url: string;
    method: string;
    network: string;
    verdict: string;
    as_of_ms: number;
    signature: SignatureCheck;
};
export type SheetApproval = {
    network: string;
    asset: string;
    pay_to: string;
    max_amount: string;
    tx: string | null;
    at_ms: number;
    signature: SignatureCheck;
};
export type SheetTransfer = {
    network: string;
    tx: string;
    asset: string;
    from: string;
    to: string;
    amount: string;
    at_ms: number;
    final: boolean;
};
/** `sha256` and `bytes` are null when the caller does not know them. */
export type SheetAnswer = {
    status: number;
    sha256: string | null;
    bytes: number | null;
    at_ms: number;
};
export type SheetDeliveryProof = {
    url: string;
    tx: string;
    body_sha256: string;
    at_ms: number;
    signature: SignatureCheck;
};
export type PurchaseParts = {
    offer: SheetOffer;
    decision: SheetDecision | null;
    approval: SheetApproval | null;
    payment: SheetTransfer | null;
    answer: SheetAnswer | null;
    delivery_proof: SheetDeliveryProof | null;
    /** "none" when the caller looked for a refund and found none. null when nobody looked. */
    refund: SheetTransfer | "none" | null;
};
declare const PARTS: readonly ["offer", "decision", "approval", "payment", "answer", "delivery_proof", "refund"];
export type SheetPart = (typeof PARTS)[number];
/** `none_found` is used by the refund line only. */
export type LineState = "missing" | "none_found" | "differs" | "not_checked" | "agrees";
export type SheetLine = {
    part: SheetPart;
    state: LineState;
    compared: string[];
    differs: string[];
};
export type SheetOutcome = "contradicts" | "refunded" | "partly_refunded" | "delivered" | "paid_not_delivered" | "paid_answer_unknown" | "not_proven";
export type PurchaseSheet = {
    v: typeof PURCHASE_SHEET_VERSION;
    lines: SheetLine[];
    outcome: SheetOutcome;
    /** null when the parts do not show the amount. Never "0" for an unknown amount. */
    paid_units: string | null;
    returned_units: string | null;
    kept_by_shop_units: string | null;
    sheet_sha256: string;
};
export type PurchaseSheetResult = {
    ok: true;
    sheet: PurchaseSheet;
} | {
    ok: false;
    problems: string[];
};
export declare function purchaseSheet(input: unknown): PurchaseSheetResult;
export {};
