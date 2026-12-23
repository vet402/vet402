import type { SafePayJournal } from "@vet402/sdk";
/** A directory, or `off` to remember payments in memory only. */
export declare const PAYMENT_JOURNAL_ENV = "VET402_PAYMENT_JOURNAL";
export declare const JOURNAL_UNWRITABLE = "Not paid. Nothing was signed, because the record of the payment could not be written. Set VET402_PAYMENT_JOURNAL to a directory this server can write to.";
/** Said with every payment while the default directory cannot be written. Null when payments are kept on disk, or switched off on purpose. */
export declare function paymentJournalNote(): string | null;
/**
 * Undefined when switched off. Nothing is loaded or created until a payment reads it, so a refused call does not load
 * the SDK. A directory the operator named must work, or the payment stops before the wallet signs. The default one
 * falls back to memory when it cannot be written, and the results say so.
 */
export declare function paymentJournalFromEnv(env: Record<string, string | undefined>): SafePayJournal | undefined;
