import type { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { RequestId } from "@modelcontextprotocol/sdk/types.js";
import type { SafePayJournal } from "../../sdk/dist/safe-pay-journal.js";
export type PaymentAckRegistration = {
    nonce: string;
    paymentJournal?: SafePayJournal | null;
    /** Runtime ledger from @vet402/sdk (may predate acknowledgeAnswer until packages align). */
    spendLedger?: {
        acknowledgeAnswer?(input: {
            nonce: string;
        }): Promise<boolean>;
    } | null;
};
export declare function registerPaymentAck(requestId: RequestId, registration: PaymentAckRegistration): void;
export declare function dropPaymentAck(requestId: RequestId): void;
/** Patch `transport.send` so acknowledged payments clear `answerPending` after the response is written. */
export declare function installPaymentAckOnStdioTransport(transport: StdioServerTransport): void;
