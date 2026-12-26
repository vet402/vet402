import type { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { RequestId } from "@modelcontextprotocol/sdk/types.js";
import type { SafePayJournal } from "@vet402/sdk";
export declare function paymentNonceFromPayIfTrusted(result: {
    nonce?: unknown;
    signed?: boolean;
}): string | null;
export type McpToolAckExtras = {
    signal: AbortSignal;
    requestId: RequestId;
};
export type AnswerAckPersistFields = {
    savedPath?: string | null;
    answerPreview?: string | null;
    paidContentDir?: string | null;
};
export type PaymentAckRegistration = {
    nonce: string;
    paymentJournal?: SafePayJournal | null;
    /** Runtime ledger from @vet402/sdk (may predate acknowledgeAnswer until packages align). */
    spendLedger?: {
        acknowledgeAnswer?(input: {
            nonce: string;
        }): Promise<boolean>;
    } | null;
} & AnswerAckPersistFields;
export declare function answerAckPersistFieldsFromResponse(response: unknown, paidContentDir: string | undefined): AnswerAckPersistFields;
/** Register (or on abort, persist saved answer path) after a paying tool built its payload. */
export declare function planPaymentAckAfterTool(extra: McpToolAckExtras, input: {
    nonce: string | null;
    paid: boolean;
    paymentJournal?: SafePayJournal | null;
    spendLedger?: PaymentAckRegistration["spendLedger"];
} & AnswerAckPersistFields): Promise<void>;
export declare function registerPaymentAck(requestId: RequestId, registration: PaymentAckRegistration): void;
export declare function dropPaymentAck(requestId: RequestId): void;
/** Patch `transport.send` so acknowledged payments clear `answerPending` after the response is written. */
export declare function installPaymentAckOnStdioTransport(transport: StdioServerTransport): void;
