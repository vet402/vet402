/**
 * A payment journal on disk: one JSON file per request, readable by the owner only.
 *
 * It holds the authorization's public facts (nonce, payer, payee, amount, validity) and never a signature or a key.
 * A record of a purchase that was answered is removed, unless the caller named the job, because only unresolved
 * payments have to hold the next call.
 */
import { type SafePayJournal } from "./safe-pay-journal.js";
export declare function setRecordLockPauseAfterGetForTests(hook: ((key: string) => Promise<void>) | undefined): void;
export declare function setRecordLockPauseBeforePublishForTests(hook: ((path: string) => Promise<void>) | undefined): void;
export declare function setRecordLockPauseAfterPublishForTests(hook: ((path: string) => Promise<void>) | undefined): void;
/**
 * Keeps payment records in `dir`, which is created when missing. Processes that share the directory see each other's
 * payments, and of two that start the same request without an `idempotencyKey` at the same moment one signs. A call with
 * an `idempotencyKey` writes with `put`, so two such calls at the same moment can both sign.
 */
export declare function createFilePaymentJournal(dir: string): SafePayJournal;
