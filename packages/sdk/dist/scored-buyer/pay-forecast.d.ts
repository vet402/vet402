import type { SafePayJournal, SafePayJournalRecord } from "../safe-pay-journal.js";
import type { SafePayResult, safePay } from "../safe-pay.js";
import { type ForecastShape } from "./query.js";
import type { PayOutcome, ScoredDayDeps } from "./run-day.js";
/**
 * What the chain says about the authorization of one journal record. `found` only for a transfer that used that nonce.
 * `final_block_sec` is the time of the newest final block that was searched. Null when the chain could not be read.
 */
export type ReadPayment = (record: SafePayJournalRecord) => Promise<{
    found: true;
    to: string;
    amount: string;
} | {
    found: false;
    final_block_sec: number;
} | null>;
export type ForecastPayerInput = {
    safePay: typeof safePay;
    /** The wallet, the network and the vet402 settings. What decides how often and how much is paid is set here. */
    options: Omit<Parameters<typeof safePay>[2], "maxUsd" | "idempotencyKey" | "fallback" | "maxAttempts" | "allowRepeatPayment" | "paymentJournal">;
    /** Kept on disk. `settle` reads what `pay` left here. */
    journal: SafePayJournal;
    readPayment: ReadPayment;
    role: string;
    /** The shape each shop answers in, by shop URL. */
    shapes: Readonly<Record<string, ForecastShape>>;
};
/** What one safePay call means for the purchase. A payment that may still arrive, or whose amount is not clear, is `unknown`. */
export declare function forecastOutcome(result: SafePayResult, at: {
    station: string;
    local_date: string;
}): Promise<PayOutcome>;
/**
 * `pay` and `settle` for `runScoredDay`. `pay` makes one safePay call for one shop, station and date, always under the
 * same idempotency key. `settle` never pays. It reads the journal and the chain.
 */
export declare function forecastPayer(input: ForecastPayerInput): Pick<ScoredDayDeps, "pay" | "settle">;
