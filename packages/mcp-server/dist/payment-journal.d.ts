import type { SafePayJournal } from "@vet402/sdk";
/** A directory, or `off` to remember payments in memory only. */
export declare const PAYMENT_JOURNAL_ENV = "VET402_PAYMENT_JOURNAL";
/**
 * Undefined when switched off. Nothing is loaded or created until a payment reads it, so a refused call does not load
 * the SDK. A directory the operator named must work, or the payment stops before the wallet signs. The default one
 * falls back to memory when it cannot be written.
 */
export declare function paymentJournalFromEnv(env: Record<string, string | undefined>): SafePayJournal | undefined;
