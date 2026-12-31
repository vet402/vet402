import type { BuyToolInput, BuyToolOutput } from "./buy-tool-types.js";
import type { ProtectChild } from "./protect-child.js";
/** An input that was refused before anything was read or paid. */
export declare class BuyInputError extends Error {
}
type Request = Pick<BuyToolInput, "url" | "body" | "headers"> & {
    method?: string;
};
/** What the seller is asked for. A purchase that names an earlier one with `buy_again` is of the same request. */
export declare function requestKey(input: Request): string;
/** S8 body rules (first version: validated, not sent to Protect). */
export declare function validateBuyBody(method: string, body: string | undefined): string | null;
export declare function validateBuyAgain(input: BuyToolInput): string | null;
export declare function fieldsOf(raw: unknown): Record<string, unknown> | null;
export declare function normalizeBuyAgain(input: BuyToolInput): string | null;
export declare function shareRunning(input: BuyToolInput, work: () => Promise<BuyToolOutput>): Promise<BuyToolOutput>;
/** Runs the work for one key one after the other. */
export declare function inOrder<T>(key: string, work: () => Promise<T>): Promise<T>;
/** `open` is what is told until the answer is there. Null from `answer`: it will not come, so the next call decides anew. */
export declare function holdLateAnswer(input: BuyToolInput, open: BuyToolOutput, answer: Promise<BuyToolOutput | null>): void;
export declare function takeLateAnswer(input: BuyToolInput): BuyToolOutput | null;
export declare function takeLateAnswerOfRequest(input: Request): BuyToolOutput | null;
export declare function getSharedChild(): ProtectChild | null;
export declare function setSharedChild(child: ProtectChild | null): void;
export declare function getStartingChild(): Promise<ProtectChild | null> | null;
export declare function setStartingChild(p: Promise<ProtectChild | null> | null): void;
export declare function childCooldownActive(): boolean;
export declare function markChildFailed(): void;
export declare function hashFromPay(raw: unknown): string | null;
/** Tests can reset module state. */
export declare function resetBuyToolStateForTests(): void;
export {};
