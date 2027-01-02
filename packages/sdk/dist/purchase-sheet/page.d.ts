import { type SheetOutcome } from "./sheet.js";
export type PurchasePageResult = {
    ok: true;
    html: string;
} | {
    ok: false;
    problems: string[];
};
export declare const OUTCOME_SENTENCE: Record<SheetOutcome, string>;
export declare const NOTE_SENTENCE: Record<string, string>;
/** `notes` are the ones of `gatherPurchase`. Another note is shown as it is. */
export declare function purchasePage(input: unknown, notes?: readonly string[]): PurchasePageResult;
