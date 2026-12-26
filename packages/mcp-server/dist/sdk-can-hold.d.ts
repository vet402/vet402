export declare function sdkCanHold(): Promise<boolean>;
/** MCP payment tools pass holdUntilAcknowledged only when the installed SDK supports ack. */
export declare function mcpHoldUntilAcknowledged(): Promise<boolean>;
export type AcknowledgeSdk = {
    acknowledgePayment: (input: {
        nonce: string;
        paymentJournal?: unknown;
        spendLedger?: unknown;
    }) => Promise<boolean>;
    recordAnswerSavedPath: (input: {
        nonce: string;
        path: string;
        paymentJournal?: unknown;
        spendLedger?: unknown;
    }) => Promise<boolean>;
};
export declare function loadAcknowledgeSdk(): Promise<AcknowledgeSdk | null>;
/** Test-only: reset memoized capability probe. */
export declare function resetSdkCanHoldForTests(): void;
